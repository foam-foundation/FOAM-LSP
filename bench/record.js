#!/usr/bin/env node
// Records the truth bench/definition.js judges against: boots FOAM in <root> with every
// read `expr.name` rewritten to note the class `expr` really had, then drives the code.
//
//   node bench/record.js <root> <truth dir> [phase ...]
//
// Each phase (tests, objects, views; all three by default) runs in a process of its own,
// for a few minutes, and writes <truth dir>/truth.<phase>.json. The tests phase also
// writes truth.classes.json. Only class ids and offsets are written, never a value.
// It runs the project's code: file writes outside <truth dir>, the network, child
// processes and process.exit are blocked inside node, which is not a sandbox.
'use strict';
const childProcess = require('child_process');
const fs     = require('fs');
const path   = require('path');
const Module = require('module');

const tree = require('../lib/read/tree');

const PHASES = [ 'tests', 'objects', 'views' ];
// A phase stops driving after this long and writes what it has.
const PHASE_MS = 8 * 60 * 1000;
// What a chain such as foam.u2.Element starts with: a package or a JS global, not a value.
const NOT_A_VALUE = /^(foam|com|globalThis|window|Math|JSON|Object|console|process|module|exports)$/;

const writeFile = fs.writeFileSync.bind(fs);
const exit      = process.exit.bind(process);
const report    = function(line) { process.stderr.write(line + '\n'); };

// ---- safety: the driven code must not reach anything outside this process --------------

function block() {
  const no = function(what) { return function() { throw new Error('blocked ' + what); }; };
  const replace = function(owner, label, names, by) {
    names.forEach(function(n) { if ( typeof owner[n] === 'function' ) owner[n] = by ? by(label + n) : no(label + n); });
  };
  const writes = [ 'appendFile', 'chmod', 'chown', 'copyFile', 'cp', 'lchown', 'link', 'lutimes', 'mkdir', 'mkdtemp',
    'rename', 'rm', 'rmdir', 'symlink', 'truncate', 'unlink', 'utimes', 'writeFile' ];
  const sync = writes.map(function(n) { return n + 'Sync'; });
  replace(fs, 'fs.', writes.concat(sync, 'createWriteStream'));
  replace(fs.promises, 'fs.promises.', writes.concat('open'), function(what) {
    return function() { return Promise.reject(new Error('blocked ' + what)); };
  });
  [ 'open', 'openSync' ].forEach(function(n) {
    const real = fs[n];
    fs[n] = function(p, flags) {
      if ( flags && flags !== 'r' && typeof flags !== 'function' ) throw new Error('blocked fs.' + n);
      return real.apply(this, arguments);
    };
  });
  replace(childProcess, 'child_process.', Object.keys(childProcess));
  replace(require('net').Socket.prototype, 'net.', [ 'connect' ]);
  replace(require('net').Server.prototype, 'net.', [ 'listen' ]);
  replace(require('dgram'), 'dgram.', [ 'createSocket' ]);
  replace(require('worker_threads'), 'worker_threads.', [ 'Worker' ]);
  globalThis.fetch = no('fetch');
  globalThis.WebSocket = no('WebSocket');
  process.exit = process.kill = function() {};
  console.log = console.warn = console.info = console.error = console.debug = console.trace = console.assert = function() {};
}

// ---- the recorder ----------------------------------------------------------------------

const sites = [];   // [ file, offset where the name ends ]
const seen  = [];   // by site: the classes its receiver had
let stepEnd = 0, stepName = '', calls = 0;
const slow = new Set();

// 'i:<class>' for an instance or a prototype, 'c:<class>' for the class, else null.
function classOf(v) {
  if ( v === null || v === undefined || typeof v !== 'object' && typeof v !== 'function' ) return null;
  try {
    if ( v.prototype && v.prototype.cls_ === v ) return 'c:' + v.id;
    const c = v.cls_;
    return c && c.id && c.model_ ? 'i:' + c.id : null;
  } catch ( e ) { return null; }
}

// Stands around every receiver. It is also the only way to stop a loop in driven code:
// a step over its time is thrown out of.
globalThis.$R = function(site, v) {
  if ( stepEnd && ( ++calls & 1023 ) === 0 && Date.now() > stepEnd ) {
    stepEnd = Date.now() + 300;
    slow.add(stepName);
    throw new Error('step over its time');
  }
  const k = classOf(v);
  if ( k === null ) return v;
  const list = seen[site] || ( seen[site] = [] );
  if ( list.length < 24 && list.indexOf(k) === -1 ) list.push(k);
  return v;
};

function step(name, ms) { stepName = name; stepEnd = Date.now() + ms; }

// Whether `n` is in an optional chain after its `?.`, so that a call around it would end the chain.
function optionalBelow(n) {
  return n.type === 'MemberExpression' ? n.optional || optionalBelow(n.object) :
    n.type === 'CallExpression' && ( n.optional || optionalBelow(n.callee) );
}

// `text` with each read `expr.name` as `$R(site, expr).name`, or null if it does not parse.
function rewrite(file, text) {
  let parsed;
  try { parsed = tree.parse(text); } catch ( e ) { return null; }
  if ( parsed.broken ) return null;
  // [ offset, 0 closes and 1 opens, text ], an outer node's before an inner one's.
  const inserts = [];
  const visit = function(node) {
    // `new $R(0, a).B()` would construct $R.
    if ( node.type === 'NewExpression' && /^(Member|TaggedTemplate)Expression$/.test(node.callee.type) ) {
      inserts.push([ node.callee.start, 1, '(' ], [ node.callee.end, 0, ')' ]);
    }
    if ( node.type === 'MemberExpression' && ! node.computed && node.property.type === 'Identifier' && node.object.type !== 'Super' &&
        ( node.optional || ! optionalBelow(node.object) ) ) {
      let first = node.object;
      while ( first.type === 'MemberExpression' ) first = first.object;
      if ( node.object.type === 'CallExpression' || ! ( first.type === 'Identifier' && NOT_A_VALUE.test(first.name) ) ) {
        const comma = node.object.type === 'SequenceExpression';
        // The space keeps `return'a'.length` from becoming `return$R(`.
        inserts.push([ node.object.start, 1, ' $R(' + sites.length + ( comma ? ',(' : ',' ) ], [ node.object.end, 0, comma ? '))' : ')' ]);
        sites.push([ file, node.property.end ]);
      }
    }
    tree.children(node).forEach(visit);
  };
  try { visit(parsed.tree); } catch ( e ) { return null; }
  inserts.sort(function(a, b) { return a[0] - b[0] || a[1] - b[1]; });
  let out = '', at = 0;
  inserts.forEach(function(i) { out += text.slice(at, i[0]) + i[2]; at = i[0]; });
  return out + text.slice(at);
}

// Rewrites the .js files under the src folders of the project and its foam3 as they load.
function instrument(roots) {
  const folders = [ roots.project, roots.foam3 ].map(function(r) { return path.join(r, 'src') + path.sep; });
  const boot = [ 'foam.js', 'foam_node.js' ].map(function(f) { return path.join(roots.foam3, 'src', f); });
  const load = Module._extensions['.js'];
  Module._extensions['.js'] = function(module, file) {
    const ours = folders.some(function(f) { return file.startsWith(f); }) && path.basename(file) !== 'pom.js' && boot.indexOf(file) === -1;
    const text = ours && rewrite(file, fs.readFileSync(file, 'utf8'));
    if ( ! text ) return load.apply(this, arguments);
    try { module._compile(text, file); }
    catch ( e ) {
      if ( ! ( e instanceof SyntaxError ) ) throw e;
      report('rewritten text does not parse, loaded as written: ' + file);
      return load.apply(this, arguments);
    }
  };
}

// ---- a page that is only objects, so that views can render -----------------------------

const listeners = [];

class Node {
  constructor(name) {
    const classes = new Set();
    Object.assign(this, { nodeName: name || 'DIV', tagName: name || 'DIV', childNodes: [], dataset: {}, attrs: {}, value: '', files: [],
      style: { setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } },
      classList: { add: (...a) => a.forEach((c) => classes.add(c)), remove: (...a) => a.forEach((c) => classes.delete(c)),
        contains: (c) => classes.has(c), toggle() {} },
      sheet: { insertRule() {}, deleteRule() {}, cssRules: [] } });
    this.offsetWidth = this.offsetHeight = this.clientWidth = this.clientHeight = this.scrollHeight = this.scrollTop = this.scrollLeft = 100;
  }
  get children() { return this.childNodes; }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get nextSibling() { return this.sibling(1); }
  get previousSibling() { return this.sibling(-1); }
  get parentElement() { return this.parentNode; }
  get isConnected() { return true; }
  get ownerDocument() { return globalThis.document; }
  sibling(d) { const p = this.parentNode; return p && p.childNodes[p.childNodes.indexOf(this) + d] || null; }
  insertBefore(c, ref) {
    c.remove();
    const i = this.childNodes.indexOf(ref);
    this.childNodes.splice(i === -1 ? this.childNodes.length : i, 0, c);
    c.parentNode = this;
    return c;
  }
  appendChild(c) { return this.insertBefore(c, null); }
  append(...a) { a.forEach((c) => c instanceof Node && this.appendChild(c)); }
  removeChild(c) {
    const i = this.childNodes.indexOf(c);
    if ( i !== -1 ) this.childNodes.splice(i, 1);
    c.parentNode = null;
    return c;
  }
  remove() { if ( this.parentNode ) this.parentNode.removeChild(this); }
  replaceWith(c) { if ( this.parentNode ) this.parentNode.insertBefore(c, this); this.remove(); }
  replaceChildren() { this.childNodes = []; }
  setAttribute(k, v) { this.attrs[k] = v; }
  getAttribute(k) { return this.attrs[k] === undefined ? null : this.attrs[k]; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  addEventListener(type, f) { listeners.push([ type, f, this ]); }
  removeEventListener() {}
  dispatchEvent() { return true; }
  focus() {}
  blur() {}
  click() {}
  select() {}
  setSelectionRange() {}
  scrollTo() {}
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, left: 0, right: 100, bottom: 100, width: 100, height: 100, x: 0, y: 0 }; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest() { return null; }
  contains() { return false; }
  matches() { return false; }
  attachShadow() { return new Node('S'); }
  animate() { return { finished: Promise.resolve(), cancel() {} }; }
  getContext() {
    return new Proxy({}, { get: (t, k) => k === 'measureText' ? () => ({ width: 10 }) : k in t ? t[k] : () => ({ addColorStop() {}, data: [] }) });
  }
  toDataURL() { return ''; }
}

// Sets the globals a browser would have; returns the ones FOAM's context takes.
function fakePage() {
  const location = { hash: '', href: 'http://localhost/', search: '', host: 'localhost', hostname: 'localhost', protocol: 'http:',
    origin: 'http://localhost', pathname: '/', assign() {}, reload() {}, replace() {} };
  const document = Object.assign(new Node('#document'), {
    createElement: (n) => new Node(String(n).toUpperCase()), createElementNS: (ns, n) => new Node(n),
    createTextNode: (text) => Object.assign(new Node('#text'), { textContent: text }),
    createComment: () => new Node('#comment'), createDocumentFragment: () => new Node('#f'),
    createRange: () => ({ setStart() {}, setEnd() {}, getBoundingClientRect: () => ({}) }),
    body: new Node('BODY'), head: new Node('HEAD'), documentElement: new Node('HTML'),
    getElementById: () => null, getElementsByTagName: () => [], getElementsByClassName: () => [], execCommand: () => true,
    cookie: '', location: location, visibilityState: 'visible', u2Roots: new Set(),
    fonts: { ready: Promise.resolve(), add() {}, load: () => Promise.resolve([]) }
  });
  const storage = function() {
    const m = new Map();
    return { getItem: (k) => m.has(k) ? m.get(k) : null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), clear: () => m.clear() };
  };
  const observer = class { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } };
  const globals = {
    document: document, location: location, innerWidth: 1200, innerHeight: 800, devicePixelRatio: 1,
    localStorage: storage(), sessionStorage: storage(),
    navigator: { language: 'en', userAgent: 'node', platform: 'x', clipboard: { writeText: async () => {} } },
    getComputedStyle: () => ({ getPropertyValue: () => '', width: '100px', height: '100px' }),
    matchMedia: () => ({ matches: false, addListener() {}, addEventListener() {}, removeEventListener() {} }),
    requestAnimationFrame: (f) => setTimeout(f, 0), cancelAnimationFrame() {},
    addEventListener() {}, removeEventListener() {},
    history: { pushState() {}, replaceState() {}, back() {} },
    alert() {}, confirm: () => true, prompt: () => 'a', open: () => null, scrollTo() {},
    HTMLElement: Node, Element: Node, Node: Node, Image: Node,
    ResizeObserver: observer, IntersectionObserver: observer, MutationObserver: observer,
    DOMParser: class { parseFromString() { return document; } },
    FileReader: class { readAsText() {} readAsDataURL() {} }
  };
  globals.window = globals.self = globalThis;
  for ( const name in globals ) {
    // Node has some of these as getters, and keeps a few for itself.
    try { Object.defineProperty(globalThis, name, { value: globals[name], configurable: true, writable: true, enumerable: true }); }
    catch ( e ) {}
  }
  return { document: document, window: globalThis, localStorage: globals.localStorage, sessionStorage: globals.sessionStorage };
}

// ---- what the drivers are given --------------------------------------------------------

function lookup(id) { try { return foam.maybeLookup(id); } catch ( e ) { return null; } }

// { service name: class id of its records }, from the services.jrl files under src.
function services(roots) {
  const out = {};
  const walk = function(dir) {
    fs.readdirSync(dir, { withFileTypes: true }).forEach(function(e) {
      const p = path.join(dir, e.name);
      if ( e.isDirectory() ) {
        if ( e.name !== 'node_modules' && e.name[0] !== '.' ) walk(p);
      } else if ( e.name === 'services.jrl' ) {
        fs.readFileSync(p, 'utf8').split(/^p\(\{/m).slice(1).forEach(function(row) {
          const name = /["']?name["']?\s*:\s*["']([\w.]+)["']/.exec(row);
          const of   = /["']?of["']?\s*:\s*\\?["']([\w.]+)\\?["']/.exec(row) || /setOf\(\s*([\w.]+)\.getOwnClassInfo/.exec(row);
          if ( name && of && ! out[name[1]] ) out[name[1]] = of[1];
        });
      }
    });
  };
  new Set([ roots.project, roots.foam3 ]).forEach(function(r) { walk(path.join(r, 'src')); });
  return out;
}

// Sample values, so that the code behind a property has something to work on.
function fill(o, depth) {
  const lang = foam.lang;
  o.cls_.getAxiomsByClass(lang.Property).forEach(function(p) {
    if ( p.hidden && depth > 0 || /_$/.test(p.name) || p.transient && depth > 1 ) return;
    try {
      if ( lang.Enum && lang.Enum.isInstance(p) ) o[p.name] = p.of.VALUES[0];
      else if ( lang.Date.isInstance(p) ) o[p.name] = new Date(17e11);
      else if ( lang.Boolean.isInstance(p) ) o[p.name] = true;
      else if ( lang.Int.isInstance(p) ) o[p.name] = 1;
      else if ( lang.Reference.isInstance(p) ) o[p.name] = /String|EMail/.test(p.of && p.of.ID && p.of.ID.cls_.id || '') ? 'a1' : 1;
      else if ( lang.FObjectArray.isInstance(p) ) {
        if ( depth < 1 && p.of ) o[p.name] = [ make(p.of, foam.__context__, depth + 1) ].filter(Boolean);
      } else if ( lang.FObjectProperty.isInstance(p) ) {
        if ( depth < 1 && p.of && p.of.id !== 'foam.lang.FObject' && ! o[p.name] ) o[p.name] = make(p.of, foam.__context__, depth + 1);
      } else if ( lang.String.isInstance(p) && ! o[p.name] ) o[p.name] = 'a1';
    } catch ( e ) {}
  });
  return o;
}

function make(cls, x, depth) {
  try { return cls.model_.abstract ? null : fill(cls.create({}, x), depth || 0); }
  catch ( e ) { return null; }
}

// A context with the fake page, a user, and every DAO service as an MDAO of two samples.
function context(roots, page) {
  const x = foam.__context__.createSubContext(Object.assign({ translationService: null }, page));
  const of = services(roots), provided = { user: make(lookup('foam.core.auth.User'), x, 1) };
  Object.keys(of).filter(function(n) { return /DAO$/.test(n); }).forEach(function(n) {
    const cls = lookup(of[n]);
    if ( ! cls ) return;
    try {
      const dao = foam.dao.MDAO.create({ of: cls }, x);
      const o = make(cls, x, 1);
      if ( o ) {
        dao.put(o);
        const second = o.clone();
        try { second.id = typeof o.id === 'string' ? 'a2' : 2; } catch ( e ) {}
        dao.put(second);
      }
      provided[n] = dao;
    } catch ( e ) {}
  });
  return x.createSubContext(provided);
}

// { class: [ itself and what it takes members from, nearest first ] }
function ancestors(ids) {
  const out = {};
  ids.forEach(function(id) {
    const list = new Set();
    const up = function(c) {
      if ( ! c || list.has(c.id) ) return;
      list.add(c.id);
      // Own ones only: an inherited one would be listed before the parent that implements it.
      try { c.getOwnAxiomsByClass(foam.lang.Implements).forEach(function(i) { up(lookup(i.path)); }); } catch ( e ) {}
      try { ( c.model_.mixins || [] ).forEach(function(m) { up(lookup(typeof m === 'string' ? m : m.path)); }); } catch ( e ) {}
      const parent = c.model_ && c.model_.extends;
      if ( c.id !== 'foam.lang.FObject' ) up(lookup(parent || 'foam.lang.FObject') || lookup('foam.lang.' + parent));
    };
    try {
      up(lookup(id));
      // An interface's own walk reaches FObject before the class's parent does.
      if ( list.delete('foam.lang.FObject') ) list.add('foam.lang.FObject');
      out[id] = Array.from(list);
    } catch ( e ) {}
  });
  return out;
}

// ---- drivers ---------------------------------------------------------------------------

// Calls a class's own actions, and its own methods that take nothing.
function poke(o, x) {
  o.cls_.getOwnAxioms().forEach(function(a) {
    const action = foam.lang.Action.isInstance(a);
    if ( ! action && ! foam.lang.Method.isInstance(a) ) return;
    if ( /^(destroy|detach|exit|shutdown|start|stop|run|main|reload|clearInstance_|sub|describe)$/.test(a.name) ) return;
    const f = action ? a.code : o[a.name];
    if ( typeof f !== 'function' || ! action && f.length ) return;
    try {
      const r = action ? f.call(o, x) : f.call(o);
      if ( r && r.catch ) r.catch(function() {});
    } catch ( e ) {}
  });
}

const tick = function() { return new Promise(function(r) { setImmediate(r); }); };
const within = function(ms, p) { return Promise.race([ p, new Promise(function(r) { setTimeout(r, ms); }) ]); };

const DRIVERS = {
  // Every JS test.
  tests: async function(ids, x, late) {
    const Test = lookup('foam.core.test.Test');
    let n = 0;
    for ( const id of ids ) {
      if ( late() || ! Test ) break;
      try {
        step(id, 5000);
        const c = lookup(id);
        if ( c === Test || ! Test.isSubClass(c) || ! c.prototype.runTest || c.prototype.runTest === Test.prototype.runTest ) continue;
        const sub = x.createSubContext({ test() {}, print() {}, log() {}, expect() {}, error() {} });
        const t = c.create({}, sub);
        n++;
        await within(400, Promise.resolve(t.runTest(sub)).catch(function() {}));
      } catch ( e ) {}
    }
    return n + ' tests';
  },
  // Every class that is not a view: create, fill, read every property, call.
  objects: async function(ids, x, late) {
    const Element = lookup('foam.u2.Element');
    let n = 0;
    for ( const id of ids ) {
      if ( late() ) break;
      try {
        step(id, 300);
        const c = lookup(id);
        if ( ! c.model_ || Element && Element.isSubClass(c) || /Test$|script|Server|Socket|Process/i.test(id) ) continue;
        const o = make(c, x);
        if ( ! o ) continue;
        n++;
        try { c.getAxiomsByClass(foam.lang.Property).forEach(function(p) { try { o[p.name]; } catch ( e ) {} }); } catch ( e ) {}
        [ 'toSummary', 'validate', 'clone', 'hashCode', 'toString', 'stringify' ].forEach(function(m) {
          try { if ( m in o ) o[m](); } catch ( e ) {}
        });
        step(id, 300);
        poke(o, x);
      } catch ( e ) {}
      if ( n % 200 === 0 ) await tick();
    }
    return n + ' objects';
  },
  // Every view on the fake page, its data a sample of `of` or of the class it is named after.
  views: async function(ids, x, late) {
    const Element = lookup('foam.u2.Element');
    let n = 0;
    for ( const id of ids ) {
      if ( late() ) break;
      try {
        step(id, 700);
        const c = lookup(id);
        if ( ! Element || ! Element.isSubClass(c) || c.model_.abstract ) continue;
        const named = lookup(id.replace(/(DetailView|CitationView|View|ReadView|SummaryView|Card|Modal|Border)$/, ''));
        const data = c.getAxiomByName('data');
        let of = named && named !== c && ! Element.isSubClass(named) ? named : null;
        if ( ! of && data && data.of && data.of.id && data.of.id !== 'foam.lang.FObject' ) of = data.of;
        const args = {};
        if ( of && data && ! Element.isSubClass(of) ) {
          const o = make(of, x);
          if ( o ) args.data = o;
        }
        const view = c.create(args, x.createSubContext(args.data ? { data: args.data } : {}));
        n++;
        if ( view.write ) view.write();
        c.getAxiomsByClass(foam.lang.Property).forEach(function(p) { try { view[p.name]; } catch ( e ) {} });
        step(id, 300);
        poke(view, x);
      } catch ( e ) {}
      if ( n % 40 === 0 ) await tick();
    }
    return n + ' views';
  }
};

// Fires what the driven code listens to on the page.
async function fire(late) {
  const nothing = function() {};
  const all = listeners.slice();
  for ( let i = 0 ; i < all.length && ! late() ; i++ ) {
    const [ type, f, el ] = all[i];
    const event = { type: type, target: new Node(), currentTarget: new Node(), preventDefault: nothing, stopPropagation: nothing,
      stopImmediatePropagation: nothing, key: 'Enter', keyCode: 13, clientX: 1, clientY: 1, pageX: 1, pageY: 1, offsetX: 1, offsetY: 1,
      deltaY: 1, dataTransfer: { files: [], items: [], getData: () => '' }, touches: [], composedPath: () => [] };
    step('event', 200);
    try {
      if ( typeof f === 'function' ) f.call(el, event);
      else if ( f.handleEvent ) f.handleEvent(event);
    } catch ( e ) {}
    if ( i % 200 === 199 ) await tick();
  }
}

// ---- one phase, in this process --------------------------------------------------------

async function record(phase, root, out) {
  const roots = require('../lib/resolveFoam')(root);
  // pmake takes its maker from a folder.
  const maker = path.join(out, 'RecordMaker.js');
  writeFile(maker, "exports.init = function() { [ 'loadFiles', 'java', 'js', 'web', 'genjava', 'test' ].forEach(function(f) { flags[f] = true; }); };\n");
  process.chdir(roots.project);
  block();
  instrument(roots);
  Object.assign(globalThis, { SILENT: false, VERBOSE: false, DRY_RUN: false, HELP: false, NOP: '', __foamLSPRoots__: roots });
  const pmake = require(path.join(roots.foam3, 'tools', 'pmake'));
  const buildlib = require(path.join(roots.foam3, 'tools', 'buildlib'));
  buildlib.error = function() {};
  pmake.bind(buildlib, "-makers=Record -path='" + path.relative(path.join(roots.foam3, 'tools'), out) +
    "' -pom='" + path.join(roots.project, 'pom') + "'")();

  // From here an error of the driven code is nobody's concern.
  process.on('unhandledRejection', function() {});
  process.on('uncaughtException', function() {});
  const write = function(name, o) { writeFile(path.join(out, name), JSON.stringify(o)); };
  const finish = function(what) {
    const files = {};
    let n = 0;
    seen.forEach(function(list, i) {
      const [ file, end ] = sites[i];
      ( files[file] || ( files[file] = {} ) )[end] = list;
      n++;
    });
    write('truth.' + phase + '.json', files);
    report(phase + ': ' + what + ', ' + n + ' of ' + sites.length + ' sites had a class, ' + slow.size + ' steps over their time' +
      ( slow.size ? ': ' + Array.from(slow).join(' ') : '' ));
    exit(0);
  };
  const until = Date.now() + PHASE_MS;
  const late = function() { return Date.now() > until; };
  setTimeout(function() { finish('stopped'); }, PHASE_MS + 10000);

  // Twice: loading what was declared lazily declares more.
  for ( let i = 0 ; i < 2 ; i++ ) for ( const k in foam.UNUSED ) lookup(k);
  const ids = Object.keys(foam.USED).filter(lookup);
  if ( phase === 'tests' ) write('truth.classes.json', ancestors(ids));
  const x = context(roots, fakePage());
  const what = await DRIVERS[phase](ids, x, late);
  await fire(late);
  // What the driven code left to run later.
  await new Promise(function(r) { setTimeout(r, 1500); });
  finish(what + ( late() ? ' (out of time)' : '' ));
}

// ----

module.exports = { rewrite: rewrite, ancestors: ancestors, drivers: DRIVERS };

const argv = process.argv.slice(2);
if ( require.main !== module ) {
  // test/record.js loads the parts.
} else if ( argv[0] === '--phase' ) {
  record(argv[1], argv[2], argv[3]).catch(function(e) { report(String(e && e.stack)); exit(1); });
} else {
  const [ root, out ] = argv.slice(0, 2).map(function(p) { return path.resolve(p); });
  const phases = argv.length > 2 ? argv.slice(2) : PHASES;
  if ( ! out || ! phases.every(function(p) { return PHASES.indexOf(p) !== -1; }) ) {
    console.error('usage: record.js <root> <truth dir> [' + PHASES.join('|') + ' ...]');
    process.exit(2);
  }
  fs.mkdirSync(out, { recursive: true });
  phases.forEach(function(phase) {
    const file = path.join(out, 'truth.' + phase + '.json');
    fs.rmSync(file, { force: true });
    childProcess.execFileSync(process.execPath, [ __filename, '--phase', phase, root, out ], { stdio: [ 'ignore', 'ignore', 'inherit' ] });
    if ( ! fs.existsSync(file) ) { console.error(phase + ' phase wrote nothing'); process.exit(1); }
  });
  fs.rmSync(path.join(out, 'RecordMaker.js'), { force: true });
}
