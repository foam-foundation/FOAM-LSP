#!/usr/bin/env node
// Judges textDocument/hover and signatureHelp of this checkout against another commit's, on
// the positions that bench/definition.js and bench/java.js asked, against their truth.
//
//   node bench/hover.js <root> <definition positions.json> <java root> <java positions.json> <ref> <out dir> [--held]
//
// A hover is right when it describes the member (or class) the truth names: its class is read
// from the hover, or, for a property's text that names none, the text is the one the truth's
// class gives. Signature help is asked inside the calls of those positions, with the file whole
// and with it cut at the cursor. The .java files are held back: they are scored only with --held.
'use strict';
const { execFileSync } = require('child_process');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const { boot, hash, judge, inputsKey } = require('./definition');

const repo = path.join(__dirname, '..');

function serve(root, checkout) {
  process.chdir(root);
  boot(checkout, 'LSP');
  // The maker started a server on stdin.
  process.stdin.removeAllListeners('data');
  process.stdin.removeAllListeners('end');
  process.stdin.pause();
  return globalThis.__foamLSPIndex__;
}

// The rows of one corpus as { key, file, offset, set, kind, name, what, ... }.
function load(corpus, root, file) {
  const rows = JSON.parse(fs.readFileSync(file));
  const real = fs.realpathSync(root);
  return rows.map(function(r) {
    return corpus === 'js' ?
      Object.assign({ path: path.join(real, r.rel), at: r.offset, set: r.held ? 'js held' : 'js tuned' }, r) :
      Object.assign({ path: r.file, at: r.start, set2: r.set }, r, { set: r.set === 'hand' ? 'java held' : 'java tuned' });
  });
}

// ---- calls ------------------------------------------------------------------------------

// The offsets inside the call written at `at`: after its '(' and after each of its commas.
function argumentOffsets(text, at) {
  const m = /^[\w$]*\s*\(/.exec(text.slice(at, at + 200));
  if ( ! m ) return null;
  const open = at + m[0].length, out = [ open ];
  let depth = 0;
  for ( let i = open ; i < text.length && i < open + 2000 && out.length < 4 ; i++ ) {
    const c = text[i];
    if ( c === '"' || c === "'" ) { for ( i++ ; i < text.length && text[i] !== c && text[i] !== '\n' ; i++ ) if ( text[i] === '\\' ) i++; continue; }
    if ( c === '(' || c === '[' || c === '{' ) depth++;
    else if ( c === ')' || c === ']' || c === '}' ) { if ( ! depth ) break; depth--; }
    else if ( c === ',' && ! depth ) out.push(i + 1);
  }
  return out;
}

function positionAt(text, offset) {
  const before = text.slice(0, offset).split('\n');
  return { line: before.length - 1, character: before[before.length - 1].length };
}

// ---- answers ----------------------------------------------------------------------------

function answers(root, checkout, corpus, positions, out, shard, shards) {
  const index = serve(root, checkout);
  const cache = foam.parse.lsp.FileModelCache.create();
  const hover = foam.parse.lsp.handlers.HoverHandler.create({ index: index, cache: cache,
    typeTracker: foam.parse.lsp.TypeTracker && foam.parse.lsp.TypeTracker.create({ cache: cache }) });
  const signature = foam.parse.lsp.handlers.SignatureHelpHandler.create({ index: index, cache: cache });
  const rows = load(corpus, root, positions);
  const texts = new Map(), result = {};
  const timed = function(f) {
    const t = process.hrtime.bigint();
    let got, error;
    try { got = f(); } catch ( e ) { error = e.message; }
    return { got: got, error: error, ms: Number(process.hrtime.bigint() - t) / 1e6 };
  };
  rows.map(function(r, i) { return i; })
    .filter(function(i) { return hash(rows[i].path) % shards === shard; })
    .sort(function(a, b) { return rows[a].path < rows[b].path ? -1 : rows[a].path > rows[b].path ? 1 : rows[a].at - rows[b].at; })
    .forEach(function(i) {
      const r = rows[i];
      if ( ! texts.has(r.path) ) texts.set(r.path, fs.readFileSync(r.path, 'utf8'));
      const text = texts.get(r.path), uri = 'file://' + r.path;
      const ask = function() { return hover.handle(text, positionAt(text, r.at), uri); };
      timed(ask);
      const h = timed(ask);
      const a = result[i] = { md: h.got && h.got.contents.value, ms: h.ms, error: h.error };
      const method = corpus === 'js' ? /method|Class\.member/.test(r.what) : r.kind === 'M';
      // Every third call: the files of a call are read again for each cut.
      const offsets = method && hash(r.path + r.at) % 3 === 0 && argumentOffsets(text, r.at);
      if ( ! offsets ) return;
      a.calls = offsets.map(function(o) {
        return [ text, text.slice(0, o) ].map(function(t) {
          const s = timed(function() { return signature.handle(t, positionAt(t, o), uri); });
          return { label: s.got && s.got.signatures[0].label, active: s.got && s.got.activeParameter,
            guess: !! ( s.got && /^Guess:/.test(s.got.signatures[0].documentation) ), ms: s.ms, error: s.error };
        });
      });
    });
  fs.writeFileSync(out, JSON.stringify(result));
  process.exit(0);
}

// ---- score ------------------------------------------------------------------------------

function judge_(root, corpus, positions, oldFile, newFile, out) {
  const index = serve(root, repo);
  const world = foam.parse.lsp.World.create({ index: index });
  const rows = load(corpus, root, positions);
  const old = JSON.parse(fs.readFileSync(oldFile)), now = JSON.parse(fs.readFileSync(newFile));
  const lines = new Map(), written = new Map();

  // The classes the truth of a row names.
  const classesOf = function(row) {
    if ( corpus === 'java' ) return [ row.owners[0].replace(/\.Builder$/, '') ].concat(row.owners.slice(1));
    return row.places.map(function(p) {
      if ( ! written.has(p.file) ) written.set(p.file, world.readText(fs.readFileSync(p.file, 'utf8')).models);
      const m = written.get(p.file).find(function(m) { return Math.abs(m.line + 1 - p.from) <= 1; });
      return m && ( m.refines || m.id );
    }).filter(Boolean);
  };
  const lower = function(s) { return s.charAt(0).toLowerCase() + s.slice(1); };
  const plain = function(md) { return md.replace(/\n\n\*Guess: [^\n]*\*$/, '').replace(/^\*\*(Permission|Requires)[^\n]*\n\n/mg, ''); };
  // The names a row may be shown under: its own, or the property's for a getter or FOO_BAR.
  const namesOf = function(row) {
    const names = [ row.name.replace(/\$$/, ''), row.name.replace(/[$_]$/, '') ];
    const acc = /^(?:get|set|is|has|clear)([A-Z]\w*)$/.exec(row.name);
    if ( acc ) names.push(lower(acc[1]), acc[1]);
    ( row.places || [] ).forEach(function(p) { if ( p.name ) names.push(p.name); });
    return names;
  };

  // What a hover describes: { id, member }, { id }, { text: a property's, which names no class }.
  const read = function(md) {
    let m;
    if ( (m = /^```foam\n([\w.$]+)\.create\(\)/.exec(md)) ) return { id: m[1] };
    if ( /^```foam\nfoam\.LIB /.test(md) ) return { lib: true };
    if ( (m = /^```foam\n([\w.$]+)\n```/.exec(md)) ) return { id: m[1] };
    if ( (m = /^```javascript\n([\w$]+)\([^]*?\n```\n\*([\w.$]+)\*/.exec(md)) ) return { id: m[2], member: m[1] };
    if ( (m = /^```java\n[^\n]*?\b([\w$]+)\([^\n]*\n```\n\*([\w.$]+)\*/.exec(md)) ) return { id: m[2], member: m[1] };
    if ( (m = /^\*\*[^*]+\*\* (?:get|set)[\w$]+\([^\n]*\n\n(?:Getter|Setter) for `([\w$]+)` on `([\w.$]+)`/.exec(md)) ) return { id: m[2], member: m[1] };
    if ( (m = /^\*\*([\w.$]+)\.([\w$]+)\*\*\n\nEnum value/.exec(md)) ) return { id: m[1], member: m[2] };
    if ( (m = /^\*\*([\w$]+)\*\* — message[^]*?(?:\*Defined on `([\w.$]+)`)?/.exec(md)) ) return { member: m[1], id: m[2], message: true };
    if ( (m = /^\*\*([\w$]+)\*\* \(`/.exec(md)) ) return { member: m[1], text: plain(md) };
    return { other: true };
  };

  const rightMember = function(row, got, classes) {
    const names = namesOf(row);
    // A getter or setter may be shown as itself or as its property, and FOO_BAR as fooBar.
    const bare = /^(get|set)[A-Z]/.test(got.member) ? lower(got.member.slice(3)) : got.member;
    const constant = /^[A-Z][A-Z0-9_]*$/.test(row.name) && foam.String.constantize(got.member) === row.name;
    if ( ! constant && names.indexOf(bare) === -1 && names.indexOf(got.member) === -1 ) return false;
    const member = bare !== got.member && names.indexOf(bare) !== -1 ? bare : got.member;
    // A property's text names no class, and a class of the asking file may word it its own
    // way while taking it from the truth's.
    const here = got.text ? world.readText(fs.readFileSync(row.path, 'utf8')).models.map(function(m) { return m.refines || m.id; })
      .filter(function(id) { world.opened = null; const own = id && world.member(id, member); return own && own.state === 'yes' && classes.indexOf(own.owner) !== -1; }) : [];
    if ( got.text ) return classes.concat(here).some(function(k) {
      const doc = index.getPropertyDoc(k, member);
      return doc && plain(doc) === got.text;
    });
    if ( ! got.id ) return true;
    if ( classes.indexOf(got.id) !== -1 ) return true;
    // What an enum's Java has from AbstractEnum is written there.
    if ( /^get(Name|Label|Ordinal)$/.test(row.name) && got.id === 'foam.lang.AbstractEnum' ) return true;
    // The class named takes the member from where the truth says, or is where the truth's
    // class takes it from.
    world.opened = null;
    const m = world.member(got.id, member);
    if ( m.state === 'yes' && classes.indexOf(m.owner) !== -1 ) return true;
    return classes.some(function(k) { const own = world.member(k, member); return own.state === 'yes' && own.owner === got.id; });
  };

  const verdict = function(row, a) {
    const md = a.md;
    if ( corpus === 'java' && row.what.startsWith('JDK') ) return md ? 'wrong' : 'right';
    if ( ! md ) return 'none';
    const got = read(md), classes = classesOf(row);
    const isClass = corpus === 'java' ? row.kind === 'T' : row.places.every(function(p) { return ! p.name; });
    if ( got.lib || got.other ) return 'wrong';
    if ( isClass ) {
      if ( got.member || ! got.id ) return 'wrong';
      return classes.indexOf(got.id) !== -1 ? 'right' : 'wrong';
    }
    // A class where a member is asked: what a field holds says nothing wrong, the class
    // of another member of the name does.
    if ( ! got.member ) return 'type';
    return rightMember(row, got, classes) ? 'right' : 'wrong';
  };

  // The label signature help should show, or null for a method the truth gives no parameters.
  const expected = function(row) {
    const name = row.name;
    for ( const k of classesOf(row) ) {
      let axiom;
      try { axiom = index.getClass(k) && index.getClass(k).getAxiomByName(name); } catch ( e ) {}
      if ( ! axiom || ! foam.lang.Method.isInstance(axiom) ) continue;
      let params = ( axiom.args || [] ).map(function(a) { return a.name; });
      if ( ! params.length && axiom.code ) {
        const m = /function\s*\w*\s*\(([^)]*)\)/.exec(String(axiom.code));
        params = m && m[1].trim() ? m[1].split(',').map(function(p) { return p.trim(); }) : [];
      }
      if ( params.length ) return { label: name + '(' + params.join(', ') + ')', n: params.length };
    }
    return null;
  };

  const result = [];
  rows.forEach(function(row, i) {
    if ( ! now[i] ) return;
    const r = { set: row.set, what: row.what, old: verdict(row, old[i]), now: verdict(row, now[i]),
      guess: /\*Guess: /.test(now[i].md || ''), oms: old[i].ms, ms: now[i].ms, errors: now[i].error ? 1 : 0 };
    if ( r.old === 'right' && r.now !== 'right' || r.now === 'wrong' )
      r.miss = { path: row.path, at: row.at, name: row.name, classes: classesOf(row).join(','), old: ( old[i].md || '' ).slice(0, 160), now: ( now[i].md || '' ).slice(0, 160) };
    const want = now[i].calls && expected(row);
    if ( want ) {
      r.calls = [];
      now[i].calls.forEach(function(pair, k) {
        pair.forEach(function(n, half) {
          const o = old[i].calls[k][half];
          const say = function(s) {
            return ! s.label ? 'none' : s.label.replace(/\s/g, '') !== want.label.replace(/\s/g, '') ? 'wrong' :
              s.active === Math.min(k, want.n - 1) ? 'right' : 'wrong parameter';
          };
          r.calls.push({ half: half, old: say(o), now: say(n), guess: n.guess, oms: o.ms, ms: n.ms,
            miss: say(o) === 'right' && say(n) !== 'right' ? { path: row.path, at: row.at, name: row.name, got: n.label, want: want.label, arg: k } : undefined });
        });
      });
    }
    result.push(r);
  });
  fs.writeFileSync(out, JSON.stringify(result));
  process.exit(0);
}

function report(results, outDir, held) {
  const table = new Map(), calls = new Map(), times = {}, misses = [];
  const columns = [ 'right', 'wrong', 'none', 'type', 'wrong parameter' ];
  const add = function(map, key, o, n, guess) {
    if ( ! map.has(key) ) map.set(key, { n: 0, old: {}, now: {}, lost: 0, guess: 0 });
    const c = map.get(key);
    c.n++; c.old[o] = ( c.old[o] || 0 ) + 1; c.now[n] = ( c.now[n] || 0 ) + 1;
    if ( o === 'right' && n !== 'right' ) c.lost++;
    if ( guess ) c.guess++;
  };
  let errors = 0;
  results.forEach(function(r) {
    errors += r.errors;
    ( times.hoverOld = times.hoverOld || [] ).push(r.oms);
    ( times.hover = times.hover || [] ).push(r.ms);
    ( r.calls || [] ).forEach(function(c) {
      ( times.signatureOld = times.signatureOld || [] ).push(c.oms);
      ( times.signature = times.signature || [] ).push(c.ms);
    });
    if ( r.set === 'java held' && ! held ) return;
    add(table, r.set + ' | all', r.old, r.now, r.guess);
    add(table, r.set + ' | ' + r.what, r.old, r.now, r.guess);
    ( r.calls || [] ).forEach(function(c) {
      add(calls, r.set + ' | ' + ( c.half ? 'half typed' : 'whole' ), c.old, c.now, c.guess);
      if ( c.miss && /tuned/.test(r.set) ) misses.push(Object.assign({ half: c.half }, c.miss));
    });
    if ( r.miss && /tuned/.test(r.set) ) misses.push(r.miss);
  });
  const print = function(title, map) {
    console.log('\n' + title.padEnd(34) + '      n | old: ' + columns.join(' / ') + ' | new | right->not  guess');
    Array.from(map.keys()).sort().forEach(function(k) {
      const c = map.get(k);
      const show = function(t) { return columns.map(function(x) { return String(t[x] || 0).padStart(5); }).join(' '); };
      console.log(k.padEnd(34) + String(c.n).padStart(7) + ' | ' + show(c.old) + ' | ' + show(c.now) + ' | ' + String(c.lost).padStart(6) + String(c.guess).padStart(7));
    });
  };
  print('hover: set | kind', table);
  print('signature help: set | file', calls);
  console.log('\nms: median / 95th');
  Object.keys(times).forEach(function(k) {
    const ms = times[k].slice().sort(function(a, b) { return a - b; });
    console.log('  ' + k.padEnd(14) + ms[ms.length >> 1].toFixed(2) + ' / ' + ms[Math.floor(ms.length * 0.95)].toFixed(2));
  });
  console.log('errors: ' + errors);
  fs.writeFileSync(path.join(outDir, 'misses.json'), JSON.stringify(misses, null, 1));
}

// ----

const argv = process.argv.slice(2);
if ( require.main !== module ) module.exports = { serve: serve, load: load, positionAt: positionAt };
else if ( argv[0] === '--answers' ) answers(argv[1], argv[2], argv[3], argv[4], argv[5], +argv[6], +argv[7]);
else if ( argv[0] === '--report' ) report([ 'js', 'java' ].flatMap(function(c) { return JSON.parse(fs.readFileSync(path.join(argv[1], c + '.judged.json'))); }), argv[1], argv.indexOf('--held') !== -1);
else if ( argv[0] === '--judge' ) judge_(argv[1], argv[2], argv[3], argv[4], argv[5], argv[6]);
else (function() {
  const held = argv.indexOf('--held') !== -1;
  if ( held ) argv.splice(argv.indexOf('--held'), 1);
  if ( argv.length !== 6 ) { console.error('usage: hover.js <root> <definition positions.json> <java root> <java positions.json> <ref> <out dir> [--held]'); process.exit(2); }
  const [ jsRoot, jsPositions, javaRoot, javaPositions ] = argv.slice(0, 4).map(function(p) { return path.resolve(p); });
  const ref = argv[4], outDir = path.resolve(argv[5]);
  const file = function(n) { return path.join(outDir, n); };
  fs.mkdirSync(outDir, { recursive: true });
  const log = fs.openSync(file('boot.log'), 'a');
  const child = function(args) { execFileSync(process.execPath, [ '--max-old-space-size=3000', __filename ].concat(args), { stdio: [ 'ignore', 'inherit', log ] }); };
  const corpora = [ [ 'js', jsRoot, jsPositions ], [ 'java', javaRoot, javaPositions ] ];
  // <ref>'s answers are kept in <out dir>, under a name that says what they were made from.
  const kept = '.old-' + inputsKey(ref, [ jsRoot, javaRoot ], [ jsPositions, javaPositions ]) + '.json';
  if ( ! fs.existsSync(file('java' + kept)) ) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-ref-'));
    execFileSync('tar', [ '-x', '-C', dir ], { input: execFileSync('git', [ '-C', repo, 'archive', ref ], { maxBuffer: 1 << 28 }) });
    corpora.forEach(function(c) { child([ '--answers', c[1], dir, c[0], c[2], file(c[0] + kept), 0, 1 ]); });
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const results = [];
  corpora.forEach(function(c) {
    child([ '--answers', c[1], repo, c[0], c[2], file(c[0] + '.new.json'), 0, 1 ]);
    child([ '--judge', c[1], c[0], c[2], file(c[0] + kept), file(c[0] + '.new.json'), file(c[0] + '.judged.json') ]);
    results.push.apply(results, JSON.parse(fs.readFileSync(file(c[0] + '.judged.json'))));
  });
  report(results, outDir, held);
})();
