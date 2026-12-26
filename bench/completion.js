#!/usr/bin/env node
// Judges member completion and semantic tokens of this checkout against another commit's, on
// the `receiver.name` positions that bench/definition.js and bench/java.js asked, against
// their truth.
//
//   node bench/completion.js <root> <definition positions.json> <java root> <java positions.json> <ref> <out dir> [--held] [--per N]
//
// At each position the name is taken out and completion is asked right after the dot and after
// the name's first two letters, both with the file whole and cut at the cursor. A list is
// right when it holds the true member and is of a class that takes it from where the truth
// says, "missing" when it is of that class and lacks the member, else wrong. The .java files
// are held back: they are scored only with --held.
'use strict';
const { execFileSync } = require('child_process');
const fs   = require('fs');
const os   = require('os');
const path = require('path');
const crypto = require('crypto');
const { serve, load, positionAt } = require('./hover');
const { inputsKey } = require('./definition');

const repo = path.join(__dirname, '..');
// An order of the rows that says nothing about their files.
const mix = function(r) { return crypto.createHash('md5').update(r.path + ':' + r.at).digest('hex'); };
const CASES = [ 'dot', 'dot cut', 'two', 'two cut' ];

// The rows that are a member written after a dot, the same ones for every checkout.
function sample(corpus, root, positions, per) {
  const texts = new Map();
  const read = function(r) {
    if ( ! texts.has(r.path) ) texts.set(r.path, fs.readFileSync(r.path, 'utf8'));
    return texts.get(r.path);
  };
  return load(corpus, root, positions)
    .filter(function(r) { return ! /^(short name|class string|class name)/.test(r.what) && r.kind !== 'T'; })
    .sort(function(a, b) { return mix(a) < mix(b) ? -1 : 1; })
    .filter(function(r) {
      // A .js position is in the middle of its word.
      const text = read(r);
      while ( /[\w$]/.test(text[r.at - 1] || '') ) r.at--;
      r.word = /^[\w$]*/.exec(text.slice(r.at, r.at + 200))[0];
      return text[r.at - 1] === '.' && ( r.word === r.name || r.word === r.name + '$' );
    })
    .slice(0, per)
    .sort(function(a, b) { return a.path < b.path ? -1 : a.path > b.path ? 1 : a.at - b.at; });
}

const timed = function(f) {
  const t = process.hrtime.bigint();
  let got, error;
  try { got = f(); } catch ( e ) { error = e.message; }
  return { got: got, error: error, ms: Number(process.hrtime.bigint() - t) / 1e6 };
};

// ---- answers ----------------------------------------------------------------------------

function answers(root, checkout, corpus, positions, out, per) {
  const index = serve(root, checkout);
  const lsp = foam.parse.lsp, handlers = lsp.handlers;
  const cache = lsp.FileModelCache.create();
  const classifier = lsp.FileClassifier.create();
  const resolver = lsp.NameResolver.create({ index: index, cache: cache });
  const typeTracker = lsp.TypeTracker && lsp.TypeTracker.create({ cache: cache });
  const shared = { index: index, cache: cache, fileClassifier: classifier, resolver: resolver, typeTracker: typeTracker };
  const member = handlers.MemberCompletionHandler.create(shared);
  const completion = handlers.CompletionHandler.create(Object.assign({ grammar: index.getGrammar() }, shared));
  const tokens = handlers.SemanticTokenHandler.create(shared);

  // The classes a list is taken from: whose members the request read.
  let asked = [];
  [ 'getProperties', 'getMethods', 'getOwnProperties', 'getEnumValues' ].forEach(function(name) {
    const f = index[name];
    index[name] = function(id) { asked.push(id); return f.apply(this, arguments); };
  });
  const listed = resolver.membersOf;
  if ( listed ) resolver.membersOf = function(type) { if ( type && type.id ) asked.push(type.id); return listed.apply(this, arguments); };
  // Java member lists come from the JavaBinder.
  const java = resolver.javaBinder, javaListed = java && java.membersOf;
  if ( javaListed ) java.membersOf = function(type) { if ( type && type.id ) asked.push(type.id); return javaListed.apply(this, arguments); };

  // As server.js: members first, else the grammar's completion.
  const complete = function(text, position, uri) {
    let got = member.handle(text, position, uri);
    if ( ! got || ! got.items.length ) got = completion.handle(text, position, uri);
    return got;
  };

  const texts = new Map(), files = new Map(), result = [];
  sample(corpus, root, positions, per).forEach(function(r) {
    if ( ! texts.has(r.path) ) texts.set(r.path, fs.readFileSync(r.path, 'utf8'));
    const text = texts.get(r.path), uri = 'file://' + r.path;
    if ( ! files.has(r.path) ) {
      const t = timed(function() { return tokens.handle(text, uri); });
      const at = new Map();
      let line = 0, char = 0;
      const d = t.got ? t.got.data : [];
      for ( let i = 0 ; i < d.length ; i += 5 ) {
        char = d[i] ? d[i + 1] : char + d[i + 1];
        line += d[i];
        at.set(line + ':' + char, [ d[i + 3], d[i + 4], d[i + 2] ]);
      }
      files.set(r.path, { at: at, ms: t.ms, error: t.error });
    }
    const file = files.get(r.path), where = positionAt(text, r.at);
    const row = { key: r.path + ':' + r.at, token: file.at.get(where.line + ':' + where.character) || null, cases: [] };
    CASES.forEach(function(name) {
      const typed = /two/.test(name) ? r.name.slice(0, 2) : '';
      const head = text.slice(0, r.at) + typed;
      const half = /cut/.test(name) ? head : head + text.slice(r.at + r.word.length);
      asked = [];
      const c = timed(function() { return complete(half, positionAt(half, head.length), uri); });
      const items = c.got ? c.got.items : [];
      const guess = items.length && /\*Guess: ([^*]*)\*/.exec(JSON.stringify(items[0].documentation));
      row.cases.push({ size: items.length, ms: c.ms, error: c.error, guess: guess ? guess[1] : undefined, asked: Array.from(new Set(asked)).slice(-4),
        has: items.some(function(i) { return String(i.label).replace(/\(.*$/, '') === r.name; }) });
    });
    result.push(row);
  });
  const fileTimes = Array.from(files.values()).map(function(f) { return { ms: f.ms, error: f.error }; });
  fs.writeFileSync(out, JSON.stringify({ rows: result, files: fileTimes }));
  process.exit(0);
}

// ---- score ------------------------------------------------------------------------------

function judge(root, corpus, positions, oldFile, newFile, out, per) {
  const index = serve(root, repo);
  const world = foam.parse.lsp.World.create({ index: index });
  const rows = sample(corpus, root, positions, per);
  const old = JSON.parse(fs.readFileSync(oldFile)), now = JSON.parse(fs.readFileSync(newFile));
  const written = new Map();

  // The classes the truth of a row names.
  const classesOf = function(row) {
    if ( corpus === 'java' ) return [ row.owners[0].replace(/\.Builder$/, '') ].concat(row.owners.slice(1));
    return row.places.map(function(p) {
      if ( ! written.has(p.file) ) written.set(p.file, world.readText(fs.readFileSync(p.file, 'utf8')).models);
      const m = written.get(p.file).find(function(m) { return Math.abs(m.line + 1 - p.from) <= 1; });
      return m && ( m.refines || m.id );
    }).filter(Boolean);
  };
  const memberOf = function(id, name) {
    world.opened = null;
    const bare = name.replace(/\$$/, '');
    let m = world.member(id, bare);
    const acc = /^(?:get|set|is|has|clear)([A-Z]\w*)$/.exec(bare);
    if ( m.state !== 'yes' && acc ) m = world.member(id, acc[1].charAt(0).toLowerCase() + acc[1].slice(1));
    return m.state === 'yes' ? m : null;
  };
  const jdk = function(row) { return corpus === 'java' && row.what.startsWith('JDK'); };

  const verdict = function(row, a, classes) {
    if ( jdk(row) ) return a.size ? 'wrong' : 'right';
    if ( ! a.size ) return 'none';
    const owners = classes.concat(classes.map(function(k) { const m = memberOf(k, row.name); return m && m.owner; }).filter(Boolean));
    const ours = ! a.asked.length || a.asked.some(function(id) {
      const m = memberOf(id, row.name);
      return owners.indexOf(id) !== -1 || !! m && owners.indexOf(m.owner) !== -1;
    });
    return ! ours ? 'wrong' : a.has ? 'right' : 'missing';
  };

  // The token a member should get: 0 a class, 2 a property or variable, 8 a method.
  const expected = function(row, classes) {
    if ( jdk(row) ) return null;
    if ( corpus === 'java' ) return row.kind === 'M' ? 8 : 2;
    if ( /method/.test(row.what) ) return 8;
    if ( /property|import/.test(row.what) ) return 2;
    for ( const k of classes ) {
      const m = memberOf(k, row.name);
      if ( m ) return /^(methods|actions|listeners)$/.test(m.kind) ? 8 : /^(requires|classes)$/.test(m.kind) ? 0 : 2;
    }
    return null;
  };
  const tokenVerdict = function(want, token) {
    if ( ! token ) return 'none';
    const type = token[0] === 1 ? 0 : token[0];
    return type === want ? 'right' : 'wrong';
  };

  const result = rows.map(function(row, i) {
    const classes = classesOf(row);
    const r = { set: row.set, what: row.what, cases: [], miss: [] };
    now.rows[i].cases.forEach(function(n, k) {
      const o = old.rows[i].cases[k];
      const c = { name: CASES[k], old: verdict(row, o, classes), now: verdict(row, n, classes), guess: n.guess,
        osize: o.size, size: n.size, oms: o.ms, ms: n.ms, errors: n.error ? 1 : 0 };
      r.cases.push(c);
      if ( c.old === 'right' && c.now !== 'right' || c.now === 'wrong' )
        r.miss.push({ path: row.path, at: row.at, name: row.name, case: c.name, old: c.old, now: c.now, asked: n.asked, oasked: o.asked, classes: classes.join(',') });
    });
    const want = expected(row, classes);
    if ( want !== null ) r.token = { old: tokenVerdict(want, old.rows[i].token), now: tokenVerdict(want, now.rows[i].token) };
    return r;
  });
  fs.writeFileSync(out, JSON.stringify({ rows: result, files: now.files.map(function(f, i) { return { old: old.files[i].ms, ms: f.ms, errors: f.error ? 1 : 0 }; }) }));
  process.exit(0);
}

function report(results, outDir, held) {
  const columns = [ 'right', 'missing', 'wrong', 'none' ];
  const lists = new Map(), tokens = new Map(), times = {}, sizes = {}, misses = [];
  const add = function(map, key, o, n) {
    if ( ! map.has(key) ) map.set(key, { n: 0, old: {}, now: {}, lost: 0 });
    const c = map.get(key);
    c.n++; c.old[o] = ( c.old[o] || 0 ) + 1; c.now[n] = ( c.now[n] || 0 ) + 1;
    if ( o === 'right' && n !== 'right' ) c.lost++;
  };
  const time = function(key, ms) { ( times[key] = times[key] || [] ).push(ms); };
  let errors = 0;
  results.forEach(function(result) {
    result.rows.forEach(function(r) {
      r.cases.forEach(function(c) {
        errors += c.errors;
        time('completion old', c.oms);
        time('completion', c.ms);
        if ( c.osize ) ( sizes.old = sizes.old || [] ).push(c.osize);
        if ( c.size ) ( sizes.now = sizes.now || [] ).push(c.size);
      });
      if ( r.set === 'java held' && ! held || r.set === 'js held' && ! held ) return;
      r.cases.forEach(function(c) {
        if ( ! /^JDK/.test(r.what) ) add(lists, r.set + ' | ' + c.name, c.old, c.now);
        add(lists, r.set + ' | ' + r.what, c.old, c.now);
        if ( c.guess ) add(lists, r.set + ' | guess: ' + c.guess, c.old, c.now);
      });
      if ( r.token ) { add(tokens, r.set + ' | all', r.token.old, r.token.now); add(tokens, r.set + ' | ' + r.what, r.token.old, r.token.now); }
      if ( /tuned/.test(r.set) ) misses.push.apply(misses, r.miss);
    });
    result.files.forEach(function(f) { errors += f.errors; time('tokens file old', f.old); time('tokens file', f.ms); });
  });
  const print = function(title, map) {
    console.log('\n' + title.padEnd(40) + '     n | old: ' + columns.join(' / ') + ' | new | right->not');
    Array.from(map.keys()).sort().forEach(function(k) {
      const c = map.get(k);
      const show = function(t) { return columns.map(function(x) { return String(t[x] || 0).padStart(6); }).join(''); };
      console.log(k.padEnd(40) + String(c.n).padStart(6) + ' |' + show(c.old) + ' |' + show(c.now) + ' |' + String(c.lost).padStart(6));
    });
  };
  print('completion: set | case or kind', lists);
  print('semantic token: set | kind', tokens);
  const stats = function(list) {
    const s = list.slice().sort(function(a, b) { return a - b; });
    return s.length ? s[s.length >> 1].toFixed(2) + ' / ' + s[Math.floor(s.length * 0.95)].toFixed(2) : '-';
  };
  console.log('\nlist size: median / 95th   old ' + stats(sizes.old || []) + '   new ' + stats(sizes.now || []));
  console.log('ms: median / 95th');
  Object.keys(times).forEach(function(k) { console.log('  ' + k.padEnd(18) + stats(times[k])); });
  console.log('errors: ' + errors);
  fs.writeFileSync(path.join(outDir, 'misses.json'), JSON.stringify(misses, null, 1));
}

// ----

const argv = process.argv.slice(2);
if ( argv[0] === '--answers' ) answers(argv[1], argv[2], argv[3], argv[4], argv[5], +argv[6]);
else if ( argv[0] === '--judge' ) judge(argv[1], argv[2], argv[3], argv[4], argv[5], argv[6], +argv[7]);
else (function() {
  const held = argv.indexOf('--held') !== -1;
  if ( held ) argv.splice(argv.indexOf('--held'), 1);
  const at = argv.indexOf('--per'), per = at === -1 ? 2000 : +argv.splice(at, 2)[1];
  if ( argv.length !== 6 ) { console.error('usage: completion.js <root> <definition positions.json> <java root> <java positions.json> <ref> <out dir> [--held] [--per N]'); process.exit(2); }
  const [ jsRoot, jsPositions, javaRoot, javaPositions ] = argv.slice(0, 4).map(function(p) { return path.resolve(p); });
  const ref = argv[4], outDir = path.resolve(argv[5]);
  const file = function(n) { return path.join(outDir, n); };
  fs.mkdirSync(outDir, { recursive: true });
  const log = fs.openSync(file('boot.log'), 'a');
  const child = function(args) { execFileSync(process.execPath, [ '--max-old-space-size=3000', __filename ].concat(args), { stdio: [ 'ignore', 'inherit', log ] }); };
  const corpora = [ [ 'js', jsRoot, jsPositions ], [ 'java', javaRoot, javaPositions ] ];
  // <ref>'s answers are kept in <out dir>, under a name that says what they were made from.
  const kept = '.old-' + inputsKey(ref, [ jsRoot, javaRoot, per ], [ jsPositions, javaPositions ]) + '.json';
  if ( ! fs.existsSync(file('java' + kept)) ) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'foam-lsp-ref-'));
    execFileSync('tar', [ '-x', '-C', dir ], { input: execFileSync('git', [ '-C', repo, 'archive', ref ], { maxBuffer: 1 << 28 }) });
    corpora.forEach(function(c) { child([ '--answers', c[1], dir, c[0], c[2], file(c[0] + kept), per ]); });
    fs.rmSync(dir, { recursive: true, force: true });
  }
  const results = corpora.map(function(c) {
    child([ '--answers', c[1], repo, c[0], c[2], file(c[0] + '.new.json'), per ]);
    child([ '--judge', c[1], c[0], c[2], file(c[0] + kept), file(c[0] + '.new.json'), file(c[0] + '.judged.json'), per ]);
    return JSON.parse(fs.readFileSync(file(c[0] + '.judged.json')));
  });
  report(results, outDir, held);
})();
