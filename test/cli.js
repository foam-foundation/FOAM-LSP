/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The registry-free CLI (bin/foam-lsp-cli.js) and what it is built from: the git
// manifest, the per-file facts, the content-keyed store shared by worktrees.
// None of it needs the booted FOAM; the harness only supplies the test counters.

var h    = require('./_harness');
var fs   = require('fs');
var os   = require('os');
var path = require('path');
var cp   = require('child_process');
var test = h.test, section = h.section;

var reader        = require('../lib/read');
var factStore     = require('../lib/factStore');
var manifestLib   = require('../lib/manifest');
var WorktreeIndex = require('../lib/WorktreeIndex');
var commentSpans  = require('../lib/jsScan').commentSpans;
var daemon        = require('../src/daemon');
var mcp           = require('../editors/mcp/server');

// Every project here is a test repository that is its own foam3: an exported FOAM3_ROOT would replace it,
// here and in the processes started here.
var foamWas = process.env.FOAM3_ROOT;
delete process.env.FOAM3_ROOT;

var CLI = path.join(__dirname, '..', 'bin', 'foam-lsp-cli.js');
function tmp() { return fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'foam-lsp-cli-test-')); }
function git(dir, args) { return cp.execFileSync('git', [ '-C', dir ].concat(args), { stdio: [ 'ignore', 'pipe', 'pipe' ] }).toString(); }
function write(root, rel, text) {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), text);
}

var BASE = [
  "foam.CLASS({\n  package: 'a',\n  name: 'Base',\n  properties: [ 'x', { name: 'y', class: 'String' } ],\n  methods: [\n    function go() { return 1; }\n  ]\n});\n",
  "// foam.CLASS({ name: 'NotAModel' }) and a.Base in a comment\nfoam.CLASS({\n  package: 'a',\n  name: 'Child',\n  extends: 'a.Base',\n  implements: [ 'a.Iface' ],\n  requires: [ 'a.Base as B' ]\n});\nfoam.CLASS({\n  package: 'a',\n  name: 'Sibling',\n  extends: 'Base'\n});\n",
  "foam.INTERFACE({\n  package: 'a',\n  name: 'Iface',\n  methods: [ 'm' ]\n});\n"
];
// A project whose src/foam.js makes it its own foam3.
function makeRepo() {
  var root = tmp();
  git(root, [ 'init', '-q' ]);
  git(root, [ 'config', 'user.email', 't@t' ]); git(root, [ 'config', 'user.name', 't' ]);
  write(root, 'src/foam.js', '');
  write(root, 'src/a/Base.js', BASE[0]);
  write(root, 'src/a/Child.js', BASE[1]);
  write(root, 'src/a/Iface.js', BASE[2]);
  write(root, 'src/a/Other.java', "import a.Base;\nclass Other { /* a.Child */ }\n");
  write(root, 'src/a/Café.js', "foam.CLASS({ package: 'a', name: 'Cafe' });\n");
  git(root, [ 'add', '-A' ]); git(root, [ 'commit', '-qm', 'init' ]);
  return root;
}

section('CLI - comment spans');
var src = "a // x foam.A\nvar r = /\\/\\/ x/; var s = \"// no\"; /* foam.B */ foam.C(`//`)";
test(commentSpans(src).map(function(s) { return src.slice(s[0], s[1]); }).join('|') === '// x foam.A|/* foam.B */',
  'only real comments: a // inside a string, a regex or a template is not one');
[ "s.replace(/'/g, '')", "s /* it's */", "s // it's\n", "s + `'`", "f({ a: '}' })" ].forEach(function(code) {
  var line = 'x = `a ${ ' + code + " } b`; // foam.D";
  test(commentSpans(line).map(function(s) { return line.slice(s[0], s[1]); }).join('|') === '// foam.D', 'a template ends where it should with this code in it: ' + code);
});

section('CLI - facts from one file');
var fx = reader.extract('src/a/Child.js', BASE[1]);
test(fx.m.length === 2 && fx.m[0].id === 'a.Child' && fx.m[0].ln === 2, 'a model in a file after a comment that names foam.CLASS: id and 1-based line');
test(fx.m[0].ext === 'a.Base' && fx.m[0].impl[0] === 'a.Iface' && fx.m[0].req[0] === 'a.Base as B', 'extends, implements and requires (as written)');
var bx = reader.extract('src/a/Base.js', BASE[0]).m[0];
test(JSON.stringify(bx.p) === '[["x",4],["y",4]]' && JSON.stringify(bx.m) === '[["go",6]]', 'property and method lines come from the text');
var libOf = function(body) { return JSON.stringify(reader.extract('src/a/lib.js', body.join('\n')).m[0].m); };
var listed = libOf([ "foam.LIB({", "  name: 'a.Lib',", "  constants: [ { name: 'MAX', value: 1 } ],", "  methods: [", "    function one() {},", "    {", "      name: 'two',", "      code: function() { return 2; }",
  "    },", "    {", "      name: 'three',", "      code: foam.Function.memoize1(function() {})", "    },", "    function four() {}", "  ]", "});" ]);
test(listed === '[["one",5],["two",7],["three",11],["four",14],["MAX",3]]',
  'a LIB that lists its functions and constants: their names, each at its function or its `name:` key: ' + listed);
var mx = reader.extract('src/a/Members.js', [
  "foam.CLASS({",
  "  package: 'a',",
  "  name: 'Members',",
  "  constants: {",
  "    maxSize: 3,",
  "    SLASH: /[\\]}'\"]/",
  "  },",
  "  messages: [ { name: 'saveError', message: 'x' } ],",
  "  properties: [",
  "    [",
  "      'priority', 200 ],",
  "    {",
  "      class: 'Int',",
  "      name: 'gridGap',",
  "      view: { name: 'priority' }",
  "    },",
  "    { \"name\": \"quoted\" },",
  "    { name: 'Function', name: 'adapt' }",
  "  ],",
  "  actions: [",
  "    {",
  "      name: 'save'",
  "    },",
  "    function reset() {}",
  "  ],",
  "  listeners: [ { name: 'onSave', code: function() {} } ]",
  "});",
  "foam.ENUM({ package: 'a', name: 'Size', values: [",
  "  'SMALL',",
  "  { name: 'xlarge' } ] });"
].join('\n')).m;
test(JSON.stringify([ mx[0].p, mx[0].a, mx[0].l ]) === '[[["priority",11],["gridGap",14],["quoted",17],["adapt",18]],[["save",22],["reset",24]],[["onSave",26]]]',
  'properties (a pair, an object after its class, a quoted key, a doubled name), actions and listeners have the line of their name: ' + JSON.stringify([ mx[0].p, mx[0].a, mx[0].l ]));
test(JSON.stringify([ mx[0].c, mx[0].g, mx[1].v ]) === '[[["maxSize",5],["SLASH",6]],[["SAVE_ERROR",8]],[["SMALL",29],["xlarge",30]]]',
  'constants, messages (by the name FOAM gives them) and enum values are members with a line: ' + JSON.stringify([ mx[0].c, mx[0].g, mx[1].v ]));
var tricky = reader.extract('src/a/Tricky.js', [
  "if ( a ) /[)\\]]\\)/.test(a);",
  "foam.CLASS({ package: 'a', name: 'Tricky',",
  "  properties: [",
  "    'one', // a ] and a , and a {",
  "    { name: 'two', help: 'a ] and a , and a { }' },",
  "\t{\tname: 'three' },\r",
  "\t\r",
  "    /* , */ 'four',",
  "    { name: 'five', factory: function() { return /['\"\\]},]/.test(a) ? 6 / 2 : [ 1, 2 ].length / 3; } },",
  "    'six', { name: 'seven', value: ( 8 ) / 2, help: 'x / y' }, 'eight',",
  "    'ni' + 'ne', 'ten',",
  "    'last'",
  "  ] });",
  "foam.CLASS({ name: 'P', properties: [ 'x' ] }); foam.CLASS({ name: 'Q', actions: [ 'y' ],",
  "  properties: [ 'x' ] });",
  "[ 'L', 'M' ].forEach(function(n) { foam.CLASS({ name: n,",
  "  properties: [ 'x' ] }); });"
].join('\n')).m;
test(JSON.stringify(tricky[0].p) === '[["one",4],["two",5],["three",6],["four",8],["five",9],["six",10],["seven",10],["eight",10],["nine",11],["ten",11],["last",12]]',
  'brackets and commas in a comment, a string or a regex literal move no line, nor do tabs and a stray bracket: ' + JSON.stringify(tricky[0].p));
test(tricky.slice(1).every(function(r) { return r.id !== 'P' || ! r.a; }), 'the second model on a line keeps its own lists');
var code = reader.extract('src/a/Code.js', [
  "function p1() {} var make = foam.CLASS, LIST = [ 'p1', 'p2' ], S = { name: 'S' + 1 };",
  "make({ name: 'A', properties: [ 'x' ] });",
  "[ 'L', 'M' ].forEach(function(n) { foam.CLASS({ name: n, properties: [ 'x' ] }); });",
  "foam.CLASS({ name: 'B', properties: [ 'x' ], actions: [",
  "  ...LIST, 'z' ], listeners: [ S ],",
  "  methods: [",
  "    { name: 'g' + 'o', code: function() { return 7; } } ] }); // S1",
  "make({ name: 'E', properties: [ 'x' ] });"
].join('\n')).m;
test(JSON.stringify(code.map(function(r) { return r.id; })) === '["B"]', 'a model made through another name, or by a function the file calls, is not read: ' + JSON.stringify(code));
test(JSON.stringify([ code[0].a, code[0].l, code[0].m ]) === '[[["z",5]],null,[["go",7]]]',
  'what a spread or a variable puts in a list is not read, the names written there are, and strings joined with + are a name: ' + JSON.stringify(code[0]));
test(reader.extract('src/a/Rel.js', "foam.RELATIONSHIP({ sourceModel: 'a.B' });\nfoam.RELATIONSHIP({ targetModel: 'a.B' });\nfoam.RELATIONSHIP({ sourceModel: 'B', targetModel: 'a.C', forwardName: 'cs' });\nfoam.INTERFACE({ refines: 'a.I', proxy: true });\nfoam.CLASS({ name: 'N', proxy: true });\nfoam.LIB({ methods: [] });").m
  .map(function(r) { return r.id; }).join() === ',,BCCsRelationship,,N,', 'a relationship with one side has no id, and only an interface that is no refinement makes a proxy');
test(tricky.slice(1).map(function(r) { return r.id + ':' + r.p[0][1]; }).join() === 'P:14,Q:15', 'two models on one line have each its own; a call in a callback is not read: ' + JSON.stringify(tricky.slice(1)));
var made = reader.extract('src/a/Made.js', "foam.INTERFACE({\n  package: 'a', name: 'Svc', proxy: true, client: true });\nfoam.RELATIONSHIP({ sourceModel: 'a.b.Owner', targetModel: 'a.Pet', forwardName: 'pets' });").m;
test(made.map(function(r) { return r.id + ':' + r.ln; }).join() === 'a.Svc:1,a.ProxySvc:1,a.ClientSvc:1,a.b.OwnerPetPetsRelationship:3',
  'proxy: and client: make classes at the interface, and a relationship gets the id FOAM gives it: ' + made.map(function(r) { return r.id; }));
var keyed = reader.extract('src/a/Keyed.js', [
  "foam.CLASS({ name: 'Keyed', methods: [",
  "  {",
  "    name: 'put',",
  "    args: 'X x',",
  "    code: function(x) { return { name: 'put' }; }",
  "  },",
  "  {",
  "    code: function(x) {},",
  "    name: 'last'",
  "  }",
  "] });"
].join('\n')).m[0];
test(JSON.stringify(keyed.m) === '[["put",3],["last",9]]', 'a method with a name: key is at that key, not at its code: ' + JSON.stringify(keyed.m));
var stubs = reader.extract('src/a/Stubs.js', [ "foam.CLASS({", "  package: 'a',", "  name: 'Stubs',", "  methods: [", "    { name: 'one', code: function() {} },",
  "    { name: 'two', code: function() {} },", "    { name: 'three', javaCode: 'return;' }", "  ]", "});" ].join('\n')).m[0];
var same = reader.extract('src/a/Same.js', [ "foam.CLASS({", "  package: 'a', name: 'Same',", "  properties: [ { name: 'text', getter: function() { return 1; } } ],", "  methods: [",
  "    { name:  'ask', type: 'String' },", "    {", "      name: 'text2',", "      code: function() { return 1; }", "    }", "  ]", "});" ].join('\n')).m[0];
test(JSON.stringify(same.m) === '[["ask",5],["text2",7]]', 'a method is at its own element, though a property before it holds the same source: ' + JSON.stringify(same.m));
test(JSON.stringify(stubs.m) === '[["one",5],["two",6],["three",7]]', 'two methods with the same source have two lines, and one with only javaCode has its own: ' + JSON.stringify(stubs.m));
var spaced = reader.extract('src/a/Spaced.js', [ "foam.CLASS({", "  package: 'a',", "  name: 'Spaced',", "  methods: [", "    { name:'foo', javaCode: 'return;' },", "    { name: 'bar', code: function() {",
  "      return { name: 'baz' }; } },", "    { name:  'baz', javaCode: 'return;' }", "  ]", "});", "foam.CLASS({ package: 'a', name: 'Later', methods: [ { name: 'foo', code: function() {} } ] });" ].join('\n')).m[0];
test(JSON.stringify(spaced.m) === '[["foo",5],["bar",6],["baz",8]]', 'a `name:` key with no space or two, a later class with a method of that name, and the name inside the method before: ' + JSON.stringify(spaced.m));
var forms = reader.extract('src/a/R.js', [ "foam.CLASS({ refines: 'a.B', implements: [ 'javaType' ], properties: [", "  ['javaType', 'int'],", "  [", "    'of', 'x' ],", "  // one", "  'plain', // two", "  { name: 'last', value: 'plain' },", "  \"tail\",", "  // [ 'bare' ],", "  [ 'bare' ],", "  [ 'name', 'window' ],", "  'window'", "] });" ].join('\n')).m[0].p;
var inner = reader.extract('src/a/In.js', [ "foam.CLASS({ name: 'In', classes: [ { name: 'A', properties: [", "  [ 'tag', 'i' ] ] } ], properties: [", "  [ 'tag', 'b' ]", "] });" ].join('\n')).m[0].p;
test(JSON.stringify(inner) === '[["tag",3]]', 'an inner class that sets the same property is not the model\'s line: ' + JSON.stringify(inner));
test(JSON.stringify(forms) === '[["javaType",2],["of",4],["plain",6],["last",7],["tail",8],["bare",10],["name",11],["window",12]]', "a property written ['name', value] or as a plain string is recorded at the line of its name: " + JSON.stringify(forms));
var args = reader.extract('src/a/Args.js', [ "foam.INTERFACE({", "  package: 'a',", "  name: 'Args',", "  methods: [",
  "    { name: 'select', args: [ { name: 'limit' } ] },", "    { name: 'where' },", "    { name: 'limit' }", "  ]", "});" ].join('\n')).m[0].m;
test(JSON.stringify(args) === '[["select",5],["where",6],["limit",7]]', 'the name of an argument of an earlier method is not the method: ' + JSON.stringify(args));
var pOf = function(lines) { return JSON.stringify(reader.extract('src/a/P.js', lines.join('\n')).m[0].p); };
var off = pOf([ "/* foam.CLASS({ */ var s = 'foam.CLASS({'; foam.CLASS( /* c */ { name: 'P', properties: // these", "  [", "    // { name: 'x' },", "    { name: 'x' }, 'y' ] });" ]);
test(off === '[["x",4],["y",4]]', 'a comment before the model or its list, a commented-out entry, and a call in a comment or a string: ' + off);
var inSection = pOf([ "foam.CLASS({ name: 'P',", "  sections: [ { name: 's', properties: [ 'x', { name: 'y' } ] } ],", "  methods: [ function m() { return { properties: [ 'x' ] }; } ],", "  properties: [", "    'x',", "    { name: 'y' } ] });" ]);
test(inSection === '[["x",5],["y",6]]', 'a list named properties: in a section or a method is not the model\'s: ' + inSection);
var tpl = pOf([ "foam.CLASS({ name: 'P', properties: [", "  { name: 'a', value: x => `${ x ? `it's [` : { b: \"}`\" }.b } \\` [` },", "  'b',", "  [ 'c', 1 ] ] });" ]);
test(tpl === '[["a",2],["b",3],["c",4]]', 'a quote or a bracket in a template inside a template hides no later member: ' + tpl);
var spread = pOf([ "var M = [ 'q', 'bar' ]; foam.CLASS({ name: 'P', properties: [", "  ...M,", "  'r',", "  { name: 'ab', value: 'bar' },", "  [ 'x', 'xy' ] ] });" ]);
test(spread === '[["r",3],["ab",4],["x",5]]', 'after a spread, each member is at the element that names it: ' + spread);
var made = pOf([ "foam.CLASS({ name: 'P', properties: [", "  'a',", "  ...[ 'x', 'y' ].map(function(n) { return { name: n }; }) ] });" ]);
test(made === '[["a",2]]', 'members a call makes are not read: ' + made);
var two = reader.extract('src/a/Two.js', "foam.CLASS({ name: 'A', properties: [ 'x' ] }); foam.CLASS({ name: 'B', properties: [ 'x',\n  'y' ] });\n(function() { foam.CLASS({ name: 'C', properties: [ 'z' ] }); })();\n(function(f) { foam.CLASS({ name: 'D' }); }).call(this);").m;
test(JSON.stringify(two.map(function(r) { return [ r.id, r.p ]; })) === '[["A",[["x",1]]],["B",[["x",1],["y",2]]],["C",[["z",3]]],["D",null]]', 'two models on one line, and a function called where it is written: ' + JSON.stringify(two));
var joined = libOf([ "foam.LIB({ name: 'a.Lib', methods: Object.assign({}, {", "  go: function() { return 7; }", "}) });" ]);
test(joined === '[]', 'a map that a call makes is not read: ' + joined);
var wrapped = libOf([ "foam.LIB({ name: 'a.Lib', methods: [", "  (function() {", "    var map = {};", "    return function intern(v) { return map[v]; };", "  })(),", "  ...[", "    function two() {} ]", "] });" ]);
test(wrapped === '[["intern",4],["two",7]]', 'a function that a function called in the list returns, and a list written inside a spread: ' + wrapped);
var odd = reader.extract('src/a/Odd.js', "foam.ENUM({ package: 'a', name: 'E', values: [ { name: 'NOT STARTED' }, 'DONE' ] });\nfoam.CLASS({ package: PKG, name: 'V' });\nfoam.CLASS({ package: 'a', name: 'S', requires: [ 'a.B', ...[ 'a.C' ] ], implements: [ ...[ 'a.I' ] ], methods: { go: function() {} } });").m;
test(JSON.stringify(odd[0].v) === '[["NOT STARTED",1],["DONE",1]]', 'a value may have a space in its name: ' + JSON.stringify(odd[0].v));
test(odd[1].id === '', 'a class whose package is a variable has no id, not a wrong one: ' + odd[1].id);
test(reader.extract('src/a/Ref.js', "var T = 'a.B'; foam.CLASS({ package: 'a', name: 'BRefinement', refines: T });").m[0].id === '', 'nor has a refinement of a class that is a variable');
var other = reader.extract('src/a/Other.js', "bar.CLASS({ name: 'NotFoam' });\nfoam.POM({ name: 'p' });\nfoam.SCRIPT({ id: 's' });\nfoam.CLASS({ package: `a`, name: `T` });\nfoam.CLASS({ package: 'a', name: `U${1}` });").m;
test(other.map(function(r) { return r.id; }).join() === 'a.T,', 'only a foam.X call declares, and a template with ${} is no name: ' + JSON.stringify(other));
test(odd[2].req.join() === 'a.B,a.C' && odd[2].impl.join() === 'a.I' && ! odd[2].m, 'a list written inside a spread counts for requires: and implements: too, and FOAM takes no map of methods: ' + JSON.stringify(odd[2]));
var nested = "foam.CLASS({ package: 'a', name: 'Deep' });\nvar x = " + '['.repeat(20000) + ']'.repeat(20000) + ';\n', tooDeep = reader.extract('src/a/Deep.js', nested);
test(tooDeep.x === 'depth' && tooDeep.m.length === 0, 'a file nested deeper than the stack is flagged and does not throw: ' + tooDeep.x);
var commented = reader.extract('src/a/Off.js', [ "foam.CLASS({ name: 'Off',", "  // properties: [ { name: 'x' } ], methods: [ { name: 'go' } ],", "  properties: [", "    // { name: 'x' },", "    { name: 'x' }", "  ],", "  methods: [", "    /* { name: 'go' }, */", "    { name: 'go', javaCode: '' }", "  ] });" ].join('\n')).m[0];
test(JSON.stringify([ commented.p, commented.m ]) === '[[["x",5]],[["go",9]]]', 'a `name:` key in a commented-out entry is not the member: ' + JSON.stringify([ commented.p, commented.m ]));
var asValue = reader.extract('src/a/V.js', [ "foam.CLASS({ name: 'V', properties: [", "  { name: 'a', value: 'b', expression: function(x) { return x && 'b'; } },", "  'b' ] });" ].join('\n')).m[0].p;
test(JSON.stringify(asValue) === '[["a",2],["b",3]]', 'a string in the property before is not the property written as a plain string: ' + JSON.stringify(asValue));
var mapped = libOf([ "foam.LIB({", "  name: 'a.Lib',", "  constants: { MAX: 1 },", "  methods: {", "    one: function() { return 1; },", "    two() {}", "  }", "});" ]);
test(mapped === '[["one",5],["two",6],["MAX",3]]', 'a LIB that maps names to its functions and constants: each at its key: ' + mapped);
var broken = reader.extract('src/a/Broken.js', [ "foam.CLASS({ package: 'a', name: 'Before' });", "foam.CLASS({ package: 'a', name: 'B', methods: [", "  function ok() {},", "  function half() { this. },", "  function after() {}", "] });", "foam.CLASS({ package: 'a', name: 'After' });" ].join('\n'));
test(broken.x === 'syntax' && broken.m.map(function(r) { return r.id; }).join() === 'a.Before,a.B,a.After' && JSON.stringify(broken.m[1].m) === '[["ok",3],["half",4],["after",5]]',
  'a file that does not parse is flagged, and its models and members around the error are read: ' + JSON.stringify(broken));
test(reader.extract('src/a/Open.js', "foam.CLASS({ name: 'B' ").m[0].id === 'B', 'a file that ends inside a model still has it');
// Read line by line, the rest of a template that never closes is scanned once a line, and each
// line after the first is a statement of its own, until the stack overflows.
var rest = '\n' + '  x();\n'.repeat(50), open = require('../lib/read/tree').parse('var a = 1, t = `' + rest).tree.body;
test(open.length === 1 && open[0].declarations[1].init.quasis[0].value.raw === rest, 'the rest of a template that never closes is one piece of text: ' + open.length);
var regexp = reader.extract('src/a/Regexp.js', "foam.CLASS({ name: 'A', methods: [ function half() {\n  var r = /(template/;\n} ] });\nfoam.CLASS({ name: 'B' });");
test(regexp.m.map(function(r) { return r.id; }).join() === 'A,B', 'an error in a regular expression that says "template" does not hide the models after it: ' + JSON.stringify(regexp.m));
// acorn counts the lines from the start of the text in its raise, so the calls are the work.
var counted = 0, proto = require('../lib/read/acorn/acorn').Parser.prototype, raisers = [ proto.raise, proto.raiseRecoverable ];
proto.raise = proto.raiseRecoverable = function() { counted++; return raisers[0].apply(this, arguments); };
var skipped = reader.extract('src/a/Skips.js', '# 1__0\n'.repeat(50) + "foam.CLASS({ name: 'S' });");
proto.raise = raisers[0];
proto.raiseRecoverable = raisers[1];
test(counted === 1 && skipped.m.length === 1 && skipped.m[0].ln === 51, 'the errors skipped in a broken file count no lines, only the one of the strict parse does: ' + counted);
test(reader.extract('src/a/pom.js', "foam.POM({ name: 'x' });").m === undefined, 'pom.js has no models');
var named = function(text) { return reader.extract('src/a/x.js', text).t.sort().join(); };
test(named('a.util.deep.go.call(x); a.util.MAX;') === 'a.util,a.util.MAX,a.util.deep,a.util.deep.go' && named("package: 'a'; f(a.util); f(e.x.y);") === 'a.util,e.x', 'a lower-case name before a member is a token, each prefix too; the whole name only from the root of a package: ' + named('a.util.deep.go.call(x); a.util.MAX;'));
test(named("a.util.deep.Foo; x = 'a.util.deep'; import a.util.deep.*; this.a.b; self.a.b;") === 'a.util.deep.Foo', 'a package is not: before a class, a whole string, an import of it; nor is this.a.b');
test(reader.extract('src/a/X.java', 'import foam.u2.DetailView;').t.indexOf('foam.u2.DetailView') !== -1, 'a java file gives its class-id tokens');
var runs = reader.extract('src/a/Runs.js', "globalThis.ranByReader = true;\nfoam.CLASS({ package: 'a', name: 'R', flags: globalThis.ranByReader = true, properties: [ [ 'at', com.acme.Place.TOP ] ] });\nrequire('x');\nfor (;;) {}\nfoam.CLASS({ package: 'a', name: 'S' });");
test(globalThis.ranByReader === undefined && ! runs.x && runs.m.map(function(r) { return r.id; }).join() === 'a.R,a.S', 'no code of the file runs: a loop, a throw or a require stops nothing: ' + JSON.stringify(runs));

section('CLI - java types from one file');
var types = reader.extract('src/a/J.java', [
  '// class NotThis {',
  'package a.b;',
  'import c.d.Base;',
  'import static c.d.Util.go;',
  '@Marks({ String.class })',
  'public abstract class J<T extends Comparable<T>> extends Base<T> implements Local, e.f.Far {',
  '  String s = "interface Nor { ";',
  "  char brace = '{';",
  '  static class Member {}',
  '}',
  'interface Pair extends One, Base {}',
  'enum Color { RED }',
  'record Line(String text, int at) implements Local {}'
].join('\n')).m;
test(types.map(function(r) { return r.k + ' ' + r.id + ':' + r.ln; }).join() === 'JAVA CLASS a.b.J:6,JAVA INTERFACE a.b.Pair:11,JAVA ENUM a.b.Color:12,JAVA RECORD a.b.Line:13',
  'the top-level types with their lines; not a member class, nor one named in a comment or a string: ' + JSON.stringify(types));
test(types[0].ext === 'c.d.Base' && types[0].impl.join() === 'Local,e.f.Far', 'extends takes its import\'s package, a name with no import stays as written, generics are left out');
test(types[1].ext === 'One' && types[1].impl.join() === 'c.d.Base', 'an interface that extends two');
test(reader.extract('src/a/X.java', 'import foam.u2.DetailView;').m === undefined, 'a .java file that declares nothing has no rows');
var named = reader.extract('src/a/N.java', [
  'package a.b;',
  'import c.d.*;',
  'import static c.d.Util.*;',
  'import e.f.Far;',
  'class N extends Near {',
  '  Far far; // Comment',
  '  String s = "Quoted";',
  '  static class Member {}',
  '  Object o = new Member().go(Near.MAX, g.h.Full.x, Other::new);',
  '}'
].join('\n'));
test(named.m[0].wild.join() === 'c.d', 'a row has the packages its file imports whole, not a static import: ' + JSON.stringify(named.m[0]));
test(named.n.join() === 'Near,String,Object,Other', 'the names a .java file writes short, without the ones an import or the file itself explains: ' + named.n);

section('CLI - what a class takes from others');
var taking = (function() {
  var root = tmp();
  git(root, [ 'init', '-q' ]);
  write(root, 'src/foam.js', '');
  write(root, 'src/foam/lang/Core.js', "foam.CLASS({ package: 'foam.lang', name: 'FObject', methods: [ function log() {}, function clone() {} ] });\nfoam.CLASS({ package: 'foam.lang', name: 'Long' });\nfoam.INTERFACE({ package: 'foam.lang', name: 'AbstractInterface' });\n");
  write(root, 'src/a/All.js', [
    "foam.INTERFACE({ package: 'a', name: 'I', methods: [ { name: 'run' }, { name: 'log' }, { name: 'only' } ], constants: { KIND: 1 } });",
    "foam.CLASS({ package: 'a', name: 'Base', properties: [ 'userId' ], methods: [ function run() {} ], constants: { KIND: 0 } });",
    "foam.CLASS({ package: 'a', name: 'Mix', methods: [ function mixed() {} ] });",
    "foam.CLASS({ package: 'a', name: 'Long' });",
    "foam.CLASS({ package: 'a', name: 'C', extends: 'a.Base', implements: [ 'a.I' ] });",
    "foam.CLASS({ package: 'a', name: 'D', extends: 'Long' });",
    "foam.CLASS({ package: 'a', name: 'R' });",
    "foam.CLASS({ refines: 'a.R', implements: [ 'a.I' ], mixins: [ 'a.Mix' ] });",
    "foam.CLASS({ refines: 'a.R', name: 'Claim' });",
    "foam.INTERFACE({ package: 'a', name: 'Svc', proxy: true, methods: [ { name: 'go' } ] });",
    "foam.CLASS({ package: 'a', name: 'Impl', extends: 'a.ProxySvc' });",
    "foam.RELATIONSHIP({ sourceModel: 'a.Base', targetModel: 'a.C', forwardName: 'kids' });",
    "foam.CLASS({ package: 'a', name: 'Prop', properties: [ 'required' ] });",
    "foam.CLASS({ refines: 'a.Prop', messages: [ { name: 'REQUIRED', message: 'x' } ] });",
    "foam.ENUM({ package: 'a', name: 'Why', values: [ 'REVERSAL_31D' ] });",
    "foam.CLASS({ refines: 'a.OwnerPetJunction', name: 'Refined', implements: [ 'a.Face' ], properties: [ 'since' ] });",
    "foam.CLASS({ package: 'a', name: 'Leaf', extends: 'a.OwnerPetJunction' });",
    "foam.CLASS({ package: 'a', name: 'Twice', methods: [ { name: 'go', code: function() {} },\n  { name: 'go', javaCode: 'return;' } ] });",
    "foam.CLASS({ package: 'a', name: 'Asks', requires: [ 'a.Why' ], methods: [ function f() { return this.Why.REVERSAL_31D; } ] });",
    "foam.INTERFACE({ package: 'a', name: 'Face', mixins: [ 'a.Mix' ], methods: [ { name: 'mixed' } ], constants: { KIND: 2 } });",
    "foam.CLASS({ package: 'a', name: 'MixB', methods: [ function mixed() {} ] });",
    "foam.CLASS({ package: 'a', name: 'Zed', mixins: [ 'a.Mix', 'a.MixB', 'a.Gone' ], implements: [ 'a.I', 'a.Face' ] });",
    "foam.CLASS({ refines: 'Nowhere', implements: [ 'a.Face' ] });",
    "foam.CLASS({ package: 'a', name: 'Ring', extends: 'a.Rung' });",
    "foam.CLASS({ package: 'a', name: 'Rung', extends: 'a.Ring' });",
    "foam.INTERFACE({ package: 'a', name: 'Kept', proxy: true, methods: [ { name: 'go', code: function() { return this.delay; } } ] });",
    "foam.CLASS({ package: 'a', name: 'ProxyKept', properties: [ 'delay' ] });",
    "foam.CLASS({ package: 'a', name: 'Kid', extends: 'a.Again' });",
    "foam.LIB({ name: 'a.D', methods: { log: function() {} } });",
    "foam.CLASS({ package: 'a', refines: 'a.D', mixins: [ 'MixB' ] });",
    "foam.CLASS({ package: 'a', name: 'Firm', mixins: [ { path: 'a.Mix', priority: 200 } ], methods: [ function mixed() {} ] });"
  ].join('\n'));
  write(root, 'src/a/One.js', "foam.CLASS({ package: 'a', name: 'Again', methods: [ function first() {} ] });\n");
  write(root, 'src/a/Two.js', "foam.CLASS({ package: 'a', name: 'Again', methods: [ function second() {}, function clone() {} ] });\n");
  write(root, 'src/a/Zed.java', 'package a;\npublic class Zed {}\n');
  write(root, 'src/a/Late.js', "function late() { foam.CLASS({ package: 'a', name: 'Late' }); }\nfoam.CLASS({ package: 'a', name: 'Early', properties: [ 'due' ], methods: [ function f() { return this.due; } ] });\nlate();\n");
  git(root, [ 'add', '-A' ]);
  return root;
})();
var took = WorktreeIndex.open(taking).then(function(idx) {
  var at = function(s) { var d = idx.definition(s)[0]; return d ? d.symbol + ':' + d.line : 'none'; };
  test(at('a.C.run') === 'a.Base.run:2', 'a superclass method stays over the interface\'s, which has no code: ' + at('a.C.run'));
  test(at('a.C.only') === 'a.I.only:1' && at('a.C.log') === 'a.I.log:1', 'an interface method nothing else declares, FObject\'s aside: ' + at('a.C.log'));
  test(at('a.C.KIND') === 'a.I.KIND:1', 'an interface constant is taken over the superclass\'s: ' + at('a.C.KIND'));
  test(at('a.C.clone') === 'foam.lang.FObject.clone:1', 'a member of FObject resolves with no extends written: ' + at('a.C.clone'));
  test(at('a.C.USER_ID') === 'a.Base.userId:2', 'a property\'s constant name finds the property: ' + at('a.C.USER_ID'));
  test(at('a.R.mixed') === 'a.Mix.mixed:3' && at('a.R.only') === 'a.I.only:1', 'members of a mixin and of an interface a refinement adds: ' + at('a.R.mixed'));
  var i = idx.hierarchy('a.I'), r = idx.hierarchy('a.R');
  test(i.subtypes.join() === 'a.C,a.R,a.Zed' && r.implements.join() === 'a.I', 'what a refinement implements is a subtype link: ' + i.subtypes);
  test(r.mixins.join() === 'a.Mix' && idx.hierarchy('a.Mix').mixedInto.indexOf('a.R') !== -1 && ! idx.hierarchy('a.Mix').subtypes.length, 'mixins are links of their own, not subtypes');
  test(idx.hierarchy('a.D').supertypes[0] === 'foam.lang.Long', 'a short foam.lang name is that class, before one of the same package: ' + idx.hierarchy('a.D').supertypes);
  test(at('a.ProxySvc.go') === 'a.Svc.go:10' && at('a.ProxySvc') === 'a.ProxySvc:10', 'a proxy class is at its interface, with its methods');
  test(idx.hierarchy('a.Impl').supertypes.join() === 'a.ProxySvc,foam.lang.FObject' && idx.hierarchy('a.Svc').subtypes.join() === 'a.ProxySvc' && idx.hierarchy('a.ProxySvc').subtypes.join() === 'a.Impl',
    'the chain goes through a proxy class, and lists its subclasses');
  test(idx.defs.has('a.BaseCKidsRelationship') && idx.hierarchy('a.R').supertypes.join() === 'foam.lang.FObject', 'a nameless relationship is no parent of its package\'s classes: ' + idx.hierarchy('a.R').supertypes);
  var req = idx.definition('a.Prop.REQUIRED');
  test(req.length === 1 && req[0].symbol === 'a.Prop.REQUIRED' && req[0].line === 14, 'a member of that very name wins over a property whose constant name it is, a refinement\'s too: ' + JSON.stringify(req));
  var why = idx.memberReferences('a.Why.REVERSAL_31D');
  test(why.references.length === 1 && why.references[0].line === 20, 'a constant with a digit before a capital is found by the name FOAM gives it: ' + JSON.stringify(why));
  test(idx.definition('a.Twice.go').map(function(d) { return d.line; }).join() === '18,19', 'a member one class declares twice has both places: ' + JSON.stringify(idx.definition('a.Twice.go')));
  test(at('a.Zed.mixed') === 'a.MixB.mixed:22' && at('a.Zed.KIND') === 'a.Face.KIND:21', 'the last mixin and the last interface win: ' + at('a.Zed.mixed') + ' ' + at('a.Zed.KIND'));
  test(/^a\.Firm\.mixed:/.test(at('a.Firm.mixed')), 'the class\'s own member wins over a mixin with a priority over 100: ' + at('a.Firm.mixed'));
  test(at('a.Face.mixed') === 'a.Face.mixed:21', 'an interface\'s own method stays over its mixin\'s: ' + at('a.Face.mixed'));
  test(at('a.Zed.none') === 'none' && at('a.Ring.none') === 'none', 'a mixin no file declares, and two classes that extend each other, end the search');
  test(idx.hierarchy('a.Face').subtypes.join() === 'a.Zed' && idx.hierarchy('a.Mix').mixedInto.join() === 'a.Face,a.Firm,a.R,a.Zed', 'each class that implements it or mixes it in, once: ' + JSON.stringify([ idx.hierarchy('a.Face').subtypes, idx.hierarchy('a.Mix').mixedInto ]));
  test(at('a.D.log') === 'a.D.log:30', 'a LIB\'s own function stays over an inherited method: ' + at('a.D.log'));
  test(idx.hierarchy('a.MixB').mixedInto.join() === 'a.D,a.Zed', 'a short name in a refinement with no name is of its own package: ' + idx.hierarchy('a.MixB').mixedInto);
  var delay = idx.memberReferences('a.ProxyKept.delay'), due = idx.memberReferences('a.Early.due');
  test(! delay.references.length && due.references.length === 1, 'a this.use is of the model written around it, in any order the models are made: ' + JSON.stringify([ delay, due ]));
  test(idx.describe('src/a/All.js').models[1].endLine === 2, 'a model ends before the next one: ' + idx.describe('src/a/All.js').models[1].endLine);
  test(at('a.R') === 'a.R:7', 'a refinement never claims the class: ' + at('a.R'));
});

section('CLI - members from mixins, and constant names');
var mixing = (function() {
  var root = tmp();
  git(root, [ 'init', '-q' ]);
  write(root, 'src/foam.js', '');
  write(root, 'src/foam/lang/Core.js', "foam.CLASS({ package: 'foam.lang', name: 'FObject', methods: [ function log() {} ] });\n");
  write(root, 'src/b/All.js', [
    "foam.CLASS({ package: 'b', name: 'Deep', methods: [ function deep() {} ] });",
    "foam.CLASS({ package: 'b', name: 'Blend', mixins: [ 'b.Deep' ], methods: [ function own() {}, function both() {} ] });",
    "foam.CLASS({ package: 'b', name: 'User', mixins: [ 'b.Blend' ], constants: { maxSize: 3 }, actions: [ { name: 'sendNow' } ],",
    "  methods: [ function own() {}, function f() { this.log(); return this.deep(); } ] });",
    "foam.CLASS({ refines: 'b.User', methods: [ function both() {} ] });",
    "foam.ENUM({ package: 'b', name: 'Size', values: [ 'tooBig' ] });"
  ].join('\n'));
  git(root, [ 'add', '-A' ]);
  return root;
})();
var mixed = WorktreeIndex.open(mixing).then(function(idx) {
  var at   = function(s) { var d = idx.definition(s)[0]; return d ? d.symbol + ':' + d.line : 'none'; };
  var refs = function(s) { return idx.memberReferences(s).references.map(function(r) { return r.how + ':' + r.line; }).join(); };
  test(at('b.User.deep') === 'b.Deep.deep:1', 'a member of a mixin\'s own mixin: ' + at('b.User.deep'));
  test(at('b.User.own') === 'b.Blend.own:2', 'a mixin\'s member wins over the class\'s own, as FOAM installs it last: ' + at('b.User.own'));
  test(at('b.User.both') === 'b.User.both:5', '... and a refinement\'s wins over the mixin\'s: ' + at('b.User.both'));
  test(at('b.User.MAX_SIZE') === 'b.User.maxSize:3' && at('b.User.SEND_NOW') === 'b.User.sendNow:3' && at('b.Size.TOO_BIG') === 'b.Size.tooBig:6',
    'the constant name of a constant, an action and an enum value: ' + [ at('b.User.MAX_SIZE'), at('b.User.SEND_NOW'), at('b.Size.TOO_BIG') ]);
  test(refs('b.Deep.deep') === 'this:4', 'a use in a class that mixes the owner in, through another mixin: ' + refs('b.Deep.deep'));
  test(refs('b.User.log') === 'this:4', 'a use in the class asked about, of a member it has from FObject: ' + refs('b.User.log'));
});

section('CLI - manifest');
var repo = makeRepo();
var roots = { project: repo, foam3: repo };
write(repo, 'src/a/Base.js', BASE[0] + '// edited\n');
write(repo, 'src/a/New.js', "foam.CLASS({ package: 'a', name: 'New' });\n");
var ifaceSha = git(repo, [ 'rev-parse', 'HEAD:src/a/Iface.js' ]).trim();
git(repo, [ 'rm', '-q', '--cached', 'src/a/Other.java' ]);
fs.unlinkSync(path.join(repo, 'src/a/Iface.js'));
write(repo, 'src/a/Child.js', BASE[1] + '// staged\n');
git(repo, [ 'add', 'src/a/Child.js' ]);
var cacheWas = process.env.FOAM_LSP_CACHE_DIR;
var done = h.withCacheDir(function() { delete process.env.FOAM3_ROOT; return manifestLib.manifest(roots).then(function(files) {
  var by = {}; files.forEach(function(f) { by[f.path] = f; });
  test(by['src/foam.js'] && ! by['src/foam.js'].dirty, 'a clean file takes git\'s blob sha');
  test(by['src/foam.js'].sha === git(repo, [ 'hash-object', 'src/foam.js' ]).trim(), '... which is the file\'s blob hash');
  test(by['src/a/Other.java'] && by['src/a/Other.java'].dirty && ! by['src/a/Other.java'].deleted, 'a file git rm --cached left on disk is untracked, not deleted');
  test(by['src/a/Child.js'].dirty && by['src/a/Child.js'].sha === git(repo, [ 'hash-object', 'src/a/Child.js' ]).trim(), 'a staged edit differs from HEAD: dirty, with the index sha');
  test(by['src/a/Café.js'] && ! by['src/a/Café.js'].dirty, 'a path with a non-ASCII byte is listed (git quotes it without -z)');
  test(by['src/a/Base.js'].dirty && by['src/a/Base.js'].sha === git(repo, [ 'hash-object', 'src/a/Base.js' ]).trim(), 'a modified file is hashed from its content, same scheme');
  test(by['src/a/New.js'] && by['src/a/New.js'].dirty, 'an untracked file is listed');
  test(by['src/a/Iface.js'] && by['src/a/Iface.js'].deleted && by['src/a/Iface.js'].sha === ifaceSha, 'a file deleted in the working tree is listed as deleted, with its HEAD blob');
  test(by['src/foam.js'] && Object.keys(by).every(function(p) { return /^src\//.test(p); }), 'only files under src/ are listed');
  var fresh = tmp();
  git(fresh, [ 'init', '-q' ]);
  write(fresh, 'src/a/S.js', "foam.CLASS({ package: 'a', name: 'S' });\n");
  git(fresh, [ 'add', '-A' ]);
  return manifestLib.manifest({ project: fresh, foam3: fresh }).then(function(nf) {
    test(nf.length === 1 && nf[0].dirty, 'a repository with no commit yet lists its staged files as changed');
    return repo;
  });
}).then(function() {
  section('CLI - content-keyed cache, one per repository');
  process.env.FOAM_LSP_CACHE_DIR = tmp();
  var repo2 = makeRepo(), wt2 = path.join(tmp(), 'wt2');
  git(repo2, [ 'worktree', 'add', '-q', '-b', 'side2', wt2 ]);
  var S1, S2, extra;
  return Promise.all([ manifestLib.manifest({ project: repo, foam3: repo }), manifestLib.manifest({ project: repo2, foam3: repo2 }),
                       manifestLib.owner(repo), manifestLib.owner(repo2), manifestLib.owner(wt2) ]).then(function(m) {
    S1 = factStore.storeFile(m[2].common); S2 = factStore.storeFile(m[3].common);
    test(S1 !== S2 && factStore.storeFile(m[4].common) === S2, 'each repository has its own store, shared by its worktrees');
    return factStore.factsFor(m[0], S1).then(function(first) {
      test(first.misses === m[0].length && first.hits === 0, 'an empty store parses every file');
      return factStore.factsFor(m[0], S1);
    }).then(function(again) {
      test(again.hits === m[0].length && again.misses === 0, 'a second run parses nothing');
      return factStore.factsFor(m[1], S2);
    }).then(function() {
      return manifestLib.manifest({ project: wt2, foam3: wt2 }).then(function(mw) { return factStore.factsFor(mw, S2); });
    }).then(function(rw) {
      test(rw.misses === 0, 'another worktree (other path, other mtimes) with the same bytes parses nothing');
      fs.appendFileSync(S2, '{"k":"torn');
      return factStore.factsFor(m[1], S2);
    }).then(function(torn) {
      test(torn.hits === m[1].length, 'a torn last line is skipped');
      extra = { path: 'src/a/Extra.js', abs: path.join(repo2, 'src/a/Extra.js'), sha: 'e'.repeat(40), dirty: true };
      write(repo2, 'src/a/Extra.js', "foam.CLASS({ package: 'a', name: 'Extra' });\n");
      return factStore.factsFor(m[1].concat([ extra ]), S2);
    }).then(function() {
      var read = factStore.keyOf(extra.path, git(repo2, [ 'hash-object', 'src/a/Extra.js' ]).trim());
      var lines = fs.readFileSync(S2, 'utf8').split('\n');
      test(lines.some(function(l) { return l.indexOf('{"k":"' + read + '"') === 0; }), 'the entry after a torn line is kept on its own line');
      test(! lines.some(function(l) { return l.indexOf(extra.sha) !== -1; }), 'a file saved after the manifest is stored under the sha of the bytes read, not the manifest\'s');
      write(repo2, 'src/a/Base.js', BASE[0] + 'var changed = 1;\n');
      return manifestLib.manifest({ project: repo2, foam3: repo2 });
    }).then(function(m2) { return factStore.factsFor(m2, S2); }).then(function(edited) {
      test(edited.misses === 1, 'one edited file is the only miss');
      write(repo2, 'src/a/Extra.js', nested);
      return factStore.factsFor([ extra ], S2);
    }).then(function(deep) {
      var read = factStore.keyOf(extra.path, git(repo2, [ 'hash-object', 'src/a/Extra.js' ]).trim());
      test(deep.byPath.get(extra.path).x === 'depth' && fs.readFileSync(S2, 'utf8').indexOf(read) === -1, 'a file nested too deep for this thread is not stored: another thread may read it');
    }).then(function() {
      // A submodule checked out in a linked worktree has a git dir of its own there.
      var sub = makeRepo(), sup = makeRepo(), wts = path.join(tmp(), 'wts'), g = [ '-c', 'protocol.file.allow=always' ];
      git(sup, g.concat([ 'submodule', 'add', '-q', sub, 'foam3' ])); git(sup, [ 'commit', '-qm', 'sub' ]);
      git(sup, [ 'worktree', 'add', '-q', '-b', 'subwt', wts ]); git(wts, g.concat([ 'submodule', 'update', '-q', '--init' ]));
      return Promise.all([ sup, path.join(sup, 'foam3'), path.join(wts, 'foam3') ].map(manifestLib.owner)).then(function(o) {
        test(o[1].dir === o[0].dir && o[2].common === o[0].common, 'a submodule root, in any worktree, uses its superproject\'s store');
      });
    });
  }).then(function() {
    var big = makeRepo();
    for ( var i = 0 ; i < 320 ; i++ ) write(big, 'src/b/M' + i + '.js', BASE[0].replace('Base', 'M' + i).replace("package: 'a'", "package: 'b'"));
    git(big, [ 'add', '-A' ]); git(big, [ 'commit', '-qm', 'many' ]);
    process.env.FOAM_LSP_CACHE_DIR = tmp();
    return WorktreeIndex.open(big).then(function(idx) {
      test(idx.misses > 320 && idx.defs.has('b.M319') && idx.defs.get('b.M7').ln === 1, 'a cold cache of 320+ files is extracted, same facts');
      test(os.cpus().length < 2 || idx.workers >= 2, '... on worker threads (' + idx.workers + ')');
      if ( os.cpus().length < 2 ) return test(true, 'worker cases: skipped, one CPU runs no workers');
      // V8's baseline compiler has a crash on Node 24 before 24.22.0, so the CLI turns it off, for its
      // workers too. The trace flag prints each function that compiler queues: none of ours in a call
      // of the CLI, and some when the same index is opened without the CLI's line (that call may crash).
      var traced = function(args) {
        var r = cp.spawnSync(process.execPath, [ '--trace-baseline-batch-compilation' ].concat(args), { env: Object.assign({}, process.env, { FOAM_LSP_CACHE_DIR: tmp() }), maxBuffer: 64 * 1024 * 1024 });
        return { status: r.status, queued: ( r.stdout.toString().match(/Enqueued SFI (extractOne|tokens|row|lineOf) /g) || [] ).length };
      };
      var bare = traced([ '-e', 'require(' + JSON.stringify(path.join(__dirname, '..', 'lib', 'WorktreeIndex')) + ').open(' + JSON.stringify(big) + ')' ]);
      var call = traced([ CLI, '--root', big, 'status' ]);
      test(bare.queued > 0 && call.queued === 0 && call.status === 0, 'a cold call of the CLI runs with the baseline compiler off (functions queued: ' + call.queued + ', without the CLI\'s line: ' + bare.queued + ')');
      return manifestLib.manifest({ project: big, foam3: big });
    }).then(function(mb) {
      if ( ! mb ) return;
      var store = path.join(tmp(), 'facts-w-w.jsonl');
      mb[0] = Object.assign({}, mb[0], { sha: 'e'.repeat(40) });
      mb[1] = Object.assign({}, mb[1], { deleted: true, repo: big, abs: '/nonexistent' });
      return factStore.factsFor(mb, store).then(function(res) {
        test(res.workers >= 2 && fs.readFileSync(store, 'utf8').indexOf('e'.repeat(40)) === -1 && res.byPath.get(mb[1].path).t.length > 0,
          'on worker threads too: a miss is stored under the sha of the bytes read, and a deleted file is read from git');
      // A worker that stops before it answers: the call must fail, never hang.
      var stub = path.join(tmp(), 'exits.js'), was = factStore.workerFile, timer;
      fs.writeFileSync(stub, 'process.exit(3);\n');
      factStore.workerFile = stub;
      var fake = []; for ( var j = 0 ; j < 320 ; j++ ) fake.push({ path: 'src/x' + j + '.js', abs: stub, sha: 'x' + j });
      return Promise.race([
        factStore.factsFor(fake, path.join(tmp(), 'facts-x-y.jsonl')).then(function() { return 'resolved'; }, function(e) { return e.message; }),
        new Promise(function(r) { timer = setTimeout(function() { r('never settled'); }, h.WAIT_MS); })
      ]).then(function(how) {
        clearTimeout(timer);
        factStore.workerFile = was;
        test(/fact worker exited with 3/.test(how), 'a worker that exits before it answers fails the call, not a silent exit 0 (' + how + ')');
      });
      });
    });
  });
}).then(function() {
  section('CLI - worktree index');
  var r = makeRepo();
  return WorktreeIndex.open(r).then(function(idx) {
    var d = idx.definition('a.Base.go');
    test(d.length === 1 && d[0].path === 'src/a/Base.js' && d[0].line === 6 && d[0].kind === 'method', 'definition of Class.member: the method line');
    test(idx.definition('Base')[0].symbol === 'a.Base', 'definition by short name');
    var refs = idx.references('a.Base').references;
    var keys = refs.map(function(x) { return x.path + ':' + x.line + ':' + x.col; });
    test(keys.indexOf('src/a/Child.js:5:13') !== -1 && keys.indexOf('src/a/Child.js:7:16') !== -1, 'references: extends and requires strings with their line and column');
    test(keys.indexOf('src/a/Other.java:1:8') !== -1, 'references: a java import');
    test(! refs.some(function(x) { return x.path === 'src/a/Child.js' && x.line === 1; }), 'references: a mention in a comment is not one');
    test(refs.some(function(x) { return x.path === 'src/a/Child.js' && x.line === 9; }), 'references: a short-name extends in the same package (the model line)');
    var hi = idx.hierarchy('a.Base');
    test(hi.subtypes.join() === 'a.Child,a.Sibling', 'hierarchy: subtypes, including the short-name extends');
    test(idx.hierarchy('a.Child').supertypes.join() === 'a.Base' && idx.hierarchy('a.Child').implements.join() === 'a.Iface', 'hierarchy: supertypes and implemented interfaces');
    test(idx.symbols('sib')[0].name === 'a.Sibling' && idx.symbols('go').some(function(s) { return s.name === 'a.Base.go'; }), 'symbols: class and member names');
    var ds = idx.describe('src/a/Base.js');
    test(ds.models[0].id === 'a.Base' && ds.models[0].members.length === 3 && ds.models[0].referencedByCount === 2, 'describe: members and the other files mentioning the class');
    write(r, 'src/a/Use.js', "foam.CLASS({\n  package: 'a',\n  name: 'Use',\n  extends: 'a.Base',\n  methods: [\n    function m() {\n      // this.go() in a comment\n      this.go();\n      return self.y$.map(a.Base.Y);\n    }\n  ]\n});\n");
    write(r, 'src/a/Other.java', "import a.Base;\nclass Other { void f(Base b) { b.getY(); b.go(); } }\nclass K { Object k = Base.Y; }\n");
    write(r, 'src/a/Req.js', "foam.CLASS({ package: 'a', name: 'Req', requires: [ 'a.Base', 'a.Base as BB' ], methods: [ function f() { return [ this.Base.Y, this.BB.Y ]; } ] });\n");
    write(r, 'src/a/Ref.js', "foam.CLASS({ refines: 'a.Base', methods: [ function h() { this.go(); } ] });\n");
    write(r, 'src/a/Far.js', "var x = {}; x.go(); x.y$;\n");
    write(r, 'src/a/Near.js', "foam.CLASS({ name: 'Near', requires: [ 'a.Base' ], methods: [ function f() { return this.Y || b.Base.Y; } ] });\n");
    write(r, 'src/a/Two.js', "foam.CLASS({ package: 'a', name: 'Sub2', extends: 'a.Base',\n  documentation: 'call this.go() first',\n  javaCode: 'b.getY();',\n" +
      "  classes: [ { name: 'Inner', methods: [ function f() { return [ this.go() ]; } ] } ],\n  methods: [ function g() { this.go(); } ] });\n" +
      "foam.CLASS({ package: 'a', name: 'Lone', methods: [ function f() { this.go(); } ] });\n");
    write(r, 'src/a/Lim.js', "foam.CLASS({\n  package: 'a',\n  name: 'Lim',\n  constants: [ { name: 'MAX_ROWS', type: 'Integer', value: 3 } ],\n  methods: [\n    { name: 'a', code: function() { return MAX_ROWS; }, javaCode: 'return 1;' },\n" +
      "    { name: 'b', javaCode: `\n      // MAX_ROWS in a comment\n      String s = \"MAX_ROWS\";\n      /* MAX_ROWS */\n      if ( n > 1 )\n        n =\n           MAX_ROWS;\n    ` }\n  ]\n});\n");
    write(r, 'src/a/Peer.js', "foam.CLASS({\n  package: 'a',\n  name: 'Peer',\n  methods: [ { name: 'c', javaCode: 'return Lim.MAX_ROWS;' } ]\n});\n");
    write(r, 'src/a/Block.js', "foam.CLASS({\n  package: 'a',\n  name: 'Block',\n  extends: 'a.Lim',\n  constants: [ { name: 'lower', type: 'Integer', value: 3 } ],\n  methods: [ { name: 'c', javaCode: `\n    String s = \"\"\"\n      MAX_ROWS \"quoted\" MAX_ROWS\n    \"\"\";\n    return lower;\n  ` }, function j() { return this.LOWER; } ]\n});\n");
    write(r, 'src/a/Hides.js', "foam.CLASS({\n  package: 'a',\n  name: 'Hides',\n  extends: 'a.Lim',\n  constants: [ { name: 'MAX_ROWS', type: 'Integer', value: 4 } ],\n  methods: [ { name: 'c', javaCode: 'return MAX_ROWS;' } ]\n});\n");
    write(r, 'src/b/Lim.js', "foam.CLASS({ package: 'b', name: 'Other', methods: [ { name: 'c', javaCode: 'return Lim.MAX_ROWS;' } ] });\n");
    write(r, 'src/a/rows.jrl', 'p({"class":"a.Base","go":1,"note":"go: not a key","code":"""\n  go: 2\n"""})\n');
    return WorktreeIndex.open(r).then(function(idx3) {
      var mr = idx3.memberReferences('a.Base.go');
      var how = function(x) { return x.path + ':' + x.line + ':' + x.how; };
      var got = mr.references.map(how), cand = mr.candidates.map(how);
      test(got.indexOf('src/a/Use.js:8:this') !== -1 && cand.indexOf('src/a/Other.java:2:call') !== -1 && ! got.concat(cand).some(function(g) { return g.indexOf('Use.js:7') !== -1; }),
        'member refs: this.m in a subtype; .m on a receiver in a file naming the class is a candidate; none in a comment');
      test(mr.references.every(function(x) { return [ 'this', 'constant' ].indexOf(x.how) !== -1; }) && mr.candidates.every(function(x) { return [ 'call', 'accessor', 'slot', 'key', 'this' ].indexOf(x.how) !== -1; }),
        'member refs: sure kinds in references, name matches in candidates');
      test(! got.concat(cand).some(function(g) { return g.indexOf('Far.js') !== -1; }), 'member refs: .go on a receiver in a file that names no class of the hierarchy is not found');
      test(! got.some(function(g) { return g.indexOf('Two.js:6') !== -1; }) && cand.indexOf('src/a/Two.js:6:this') !== -1,
        'member refs: this.go() in another class of a subtype\'s file is a candidate, not a reference');
      test(got.indexOf('src/a/Two.js:5:this') !== -1 && cand.indexOf('src/a/Two.js:2:this') !== -1 && cand.indexOf('src/a/Two.js:4:this') !== -1,
        'member refs: this.go() in a subtype\'s method is a reference; in its documentation or an inner class, a candidate');
      test(JSON.stringify(mr.candidates.filter(function(x) { return x.path === 'src/a/rows.jrl'; }).map(function(x) { return x.line + ':' + x.col + ':' + x.how; })) === '["1:21:key"]',
        'member refs: the journal key "go" is a candidate; go: inside a string or a """ block is not');
      var ym = idx3.memberReferences('a.Base.y'), y = ym.references.map(how);
      test(y.indexOf('src/a/Use.js:9:this') !== -1 && y.indexOf('src/a/Use.js:9:constant') !== -1 && ym.candidates.map(how).indexOf('src/a/Other.java:2:accessor') !== -1,
        'member refs: the slot self.y$ and the constant Base.Y are references; the java getY() on a receiver is a candidate');
      test(ym.candidates.map(how).indexOf('src/a/Two.js:3:accessor') !== -1, 'member refs: getY() in java code inside a model is a candidate');
      test(y.filter(function(g) { return g === 'src/a/Req.js:1:constant'; }).length === 2 && y.indexOf('src/a/Other.java:3:constant') !== -1,
        'member refs: this.Base.Y, a requires alias this.BB.Y and java Base.Y are constant references');
      var lim = idx3.memberReferences('a.Lim.MAX_ROWS');
      test(idx3.memberReferences('a.Block.lower').references.map(function(x) { return x.path + ':' + x.line + ':' + x.how; }).join() === 'src/a/Block.js:10:constant,src/a/Block.js:11:constant',
        'member refs: a constant in lower case, alone in java code and in capitals in JS');
      test(idx3.memberReferences('a.Hides.MAX_ROWS').references.map(function(x) { return x.path + ':' + x.line; }).join() === 'src/a/Hides.js:6',
        'member refs: a class that writes the constant again has its own');
      test(lim.references.map(function(x) { return x.path + ':' + x.line + ':' + x.col + ':' + x.how; }).join() === 'src/a/Lim.js:13:12:constant,src/a/Peer.js:4:45:constant',
        'member refs: a constant alone in the class\'s own java code, and Lim.MAX_ROWS in a class of the package that does not import it; not in a java string or text block, a java comment, JS code or a subclass with a constant of its own: ' + JSON.stringify(lim.references));
      test(got.indexOf('src/a/Ref.js:1:this') !== -1, 'member refs: this.go() in a refinement of the class is a reference');
      test(! y.concat(ym.candidates.map(how)).some(function(g) { return g.indexOf('Near.js') !== -1; }), 'member refs: this.Y in a file outside the hierarchy (its own constant) and b.Base.Y (another class) are not found');
    }).then(function() {
    write(r, 'src/a/Base.js', BASE[0] + "foam.CLASS({ package: 'a', name: 'Added' });\n");
    return WorktreeIndex.open(r).then(function(idx2) {
      test(idx2.dirty.filter(function(p) { return ! /\/(Use|Other|Far|Near|Two|rows|Req|Ref|Lim|Peer|Block|Hides)\./.test(p); }).join() === 'src/a/Base.js' && idx2.defs.has('a.Added') && idx.defs.has('a.Added') === false,
        'an uncommitted edit is answered from its content, and listed as differing from HEAD');
      fs.unlinkSync(path.join(r, 'src/a/Iface.js'));
      return WorktreeIndex.open(r);
    }).then(function(idx3) {
      var gone = idx3.describe('src/a/Iface.js');
      test(idx3.dirty.indexOf('src/a/Iface.js') !== -1 && ! idx3.defs.has('a.Iface') && gone.deleted && gone.models[0].id === 'a.Iface',
        'a deleted file: out of the class graph, listed as changed, described from HEAD');
      test(gone.models[0].referencedBy.join() === 'src/a/Child.js', '... with the files that still name its class');
    });
    });
  });
}).then(function() {
  section('CLI - constants in java');
  var r = makeRepo();
  write(r, 'src/k/Lim.js', "foam.CLASS({\n  package: 'k',\n  name: 'Lim',\n  properties: [ 'size', 'dao' ],\n  constants: [ { name: 'MAX_ROWS', type: 'Integer', value: 3 } ],\n  methods: [\n    { name: 'a', javaCode: 'DAO d = null; x.f(SIZE);' },\n    { name: 'b', javaCode: 'long SIZE = 1; return SIZE;' },\n    { name: 'c', javaCode: `\n      String s = \"say \\\\\"MAX_ROWS\\\\\" MAX_ROWS\";\n      f(\"\\\\\"\", MAX_ROWS);\n    ` }\n  ]\n});\n");
  write(r, 'src/k/DAO.js', "foam.INTERFACE({ package: 'k', name: 'DAO' });\n");
  write(r, 'src/k/Peer.java', "package k;\nclass Peer { int n = Lim.MAX_ROWS; String s = \"Lim.MAX_ROWS\"; }\nclass Shell { String s = \"int n = k.Lim.MAX_ROWS;\"; }\n");
  write(r, 'src/k/Under.java', "package k;\nclass Under extends Lim {\n  int f() { return MAX_ROWS; }\n  int g(int MAX_ROWS) { return MAX_ROWS; }\n}\n");
  write(r, 'src/m/Whole.java', "package m;\nimport k.*;\nclass Whole { int n = Lim.MAX_ROWS; }\n");
  write(r, 'src/m/Whole.js', "foam.CLASS({ package: 'm', name: 'WholeJs', javaImports: [ 'k.*' ],\n  javaCode: 'int n = Lim.MAX_ROWS;' });\n");
  write(r, 'src/m/Refines.js', "foam.CLASS({ package: 'm', name: 'R', refines: 'k.DAO',\n  javaCode: 'int n = Lim.MAX_ROWS;' });\n");
  write(r, 'src/m/No.java', "package m;\nclass No { int n = Lim.MAX_ROWS; }\n");
  write(r, 'src/k/Other.java', "package k;\nimport q.Lim;\nclass Other { int n = Lim.MAX_ROWS; }\n");
  write(r, 'src/k/Other.js', "foam.CLASS({ package: 'k', name: 'OtherJs', javaImports: [ 'q.Lim' ],\n  javaCode: 'int n = Lim.MAX_ROWS;' });\n");
  return WorktreeIndex.open(r).then(function(idx) {
    var at = function(s) { return idx.memberReferences(s).references.map(function(x) { return x.path.slice(4) + ':' + x.line; }).join(); };
    test(at('k.Lim.MAX_ROWS') === 'k/Lim.js:11,k/Peer.java:2,k/Peer.java:3,k/Under.java:3,m/Refines.js:2,m/Whole.java:3,m/Whole.js:2',
      'member refs: a constant in java of the package, of one that imports it whole and of a subclass; not in a string with quotes, as a parameter, or of an imported class of the same name: ' + at('k.Lim.MAX_ROWS'));
    test(at('k.Lim.size') === 'k/Lim.js:7', 'member refs: the constant of a property alone in java, not a local variable of its name: ' + at('k.Lim.size'));
    test(at('k.Lim.dao') === '', 'member refs: DAO is the class, not the constant of a property dao: ' + at('k.Lim.dao'));
  });
}).then(function() {
  section('CLI - constants through data, and names that Java keeps apart');
  var r = makeRepo();
  write(r, 'src/k/Lim.js', "foam.CLASS({\n  package: 'k',\n  name: 'Lim',\n  properties: [ 'count', 'open' ],\n  constants: [ { name: 'MAX_ROWS', type: 'Integer', value: 3 } ]\n});\n");
  write(r, 'src/k/Mode.js', "foam.ENUM({ package: 'k', name: 'Mode', values: [ 'ON', 'OFF' ] });\n");
  write(r, 'src/k/Under.java', "package k;\nclass Under extends Lim {\n  Object a = COUNT;\n  Object b = COUNT();\n  int c(Object m) { switch ( m ) {\n    case OPEN: return 1;\n    case SHUT, OPEN: return 2;\n  } }\n  Object d = OPEN;\n  // the usual case\n  Object e = COUNT;\n  Object f = g(this::COUNT);\n  int h(Object o) { return switch ( o ) { case Lim l when g(COUNT) > 0 -> 1; default -> 2; }; }\n}\n");
  write(r, 'src/k/Nested.java', "package k;\nclass Nested extends Lim {\n  enum E { MAX_ROWS, B }\n  int f(E e) { switch ( e ) { case B, MAX_ROWS: return 1; } }\n}\n");

  write(r, 'src/k/Inner.java', "package k;\nclass Inner extends Lim {\n  int f() { return MAX_ROWS; }\n  int MAX_ROWS() { return MAX_ROWS; }\n  static class In {\n    int MAX_ROWS = 1;\n    int g() { return MAX_ROWS; }\n  }\n  int h() { return MAX_ROWS; }\n}\n");
  write(r, 'src/k/Holds.java', "package k;\nclass Holds extends Lim {\n  int MAX_ROWS = 1;\n  int f() { return MAX_ROWS; }\n}\n");
  write(r, 'src/m/Whole.java', "package m;\nimport k.*;\nclass Whole { int n = Lim.MAX_ROWS; Object o = Mode.ON; }\n");
  write(r, 'src/m/WholeJs.js', "foam.CLASS({ package: 'm', name: 'WholeJs', javaImports: [ 'k.*' ],\n  javaCode: 'int n = Lim.MAX_ROWS;' });\n");
  write(r, 'src/m/Lim.js', "foam.CLASS({ package: 'm', name: 'Lim' });\n");
  write(r, 'src/n/Whole.java', "package n;\nimport k.*;\nclass Whole { int n = Lim.MAX_ROWS; }\n");
  write(r, 'src/d/View.js', "foam.CLASS({ package: 'd', name: 'View', requires: [ 'k.Mode', 'k.Lim as Most', 'z.data.Mode' ],\n  properties: [ { name: 'p', view: function(_, X) { return [\n    X.data.Mode.ON,\n    X.data.Most.MAX_ROWS,\n    this.data.Mode.ON,\n    X.data.Nope.ON,\n    X.info.Mode.ON,\n    z.data.Mode.ON,\n    X.data.Most.COUNT,\n    X.a.data.Mode.ON\n  ]; } } ] });\n");
  write(r, 'src/z/Mode.js', "foam.ENUM({ package: 'z.data', name: 'Mode', values: [ 'ON' ] });\n");
  return WorktreeIndex.open(r).then(function(idx) {
    var at = function(s) { return idx.memberReferences(s).references.map(function(x) { return x.path.slice(4) + ':' + x.line; }).join(); };
    test(at('k.Mode.ON') === 'd/View.js:3,d/View.js:5,m/Whole.java:3', 'member refs: X.data.Mode.ON is a use of a required enum; behind another name, or as the full id of another class, it is not: ' + at('k.Mode.ON'));
    test(at('k.Lim.MAX_ROWS') === 'd/View.js:4,k/Inner.java:3,k/Inner.java:4,k/Inner.java:9,n/Whole.java:3',
      'member refs: an alias through data; a field hides the constant in its own class only, a method of its name does not; a class of the own package comes before one imported whole; in a case, the value of an enum beside it: ' + at('k.Lim.MAX_ROWS'));
    test(at('k.Lim.count') === 'd/View.js:9,k/Under.java:3,k/Under.java:11,k/Under.java:13', 'member refs: COUNT() and this::COUNT are a method, not the constant of a property count: ' + at('k.Lim.count'));
    test(at('k.Lim.open') === 'k/Under.java:9', 'member refs: case OPEN is not the constant of a property open: ' + at('k.Lim.open'));
  });
}).then(function() {
  section('CLI - constants that a static import brings in');
  var r = makeRepo();
  write(r, 'src/k/Lim.js', "foam.CLASS({\n  package: 'k',\n  name: 'Lim',\n  properties: [ 'size' ],\n  constants: [ { name: 'MAX_ROWS', type: 'Integer', value: 3 }, { name: 'MIN', type: 'Integer', value: 1 } ]\n});\n");
  write(r, 'src/k/Mode.js', "foam.ENUM({ package: 'k', name: 'Mode', values: [ 'ON', 'OFF' ] });\n");
  write(r, 'src/k/Under.js', "foam.CLASS({ package: 'k', name: 'Under', extends: 'k.Lim' });\n");
  var java = function(name, imports, body) { write(r, 'src/m/' + name + '.java', 'package m;\n' + imports + '\nclass ' + name + ' {\n  ' + body + '\n}\n'); };
  var model = function(name, jimp, body, more) {
    write(r, 'src/m/' + name + '.js', "foam.CLASS({ package: 'm', name: '" + name + "', " + ( more || '' ) + "javaImports: [ " + jimp + " ],\n  javaCode: '" + body + "' });\n");
  };
  java('Star',    'import static k.Lim.*;',            'int n = MAX_ROWS; // MAX_ROWS\n  String s = "MAX_ROWS";\n  int f(int MAX_ROWS) { return MAX_ROWS; }\n  int z = SIZE.x + other.MAX_ROWS;');
  java('One',     'import  static  k.Lim.MAX_ROWS ;',  'int n = MAX_ROWS;\n  int o = MIN;');
  java('Sub',     'import static k.Under.*;',          'int n = MAX_ROWS;');
  java('Enums',   'import static k.Mode.*;',           'Object n = ON;');
  java('Switch',  'import static k.Mode.*;',           'int f(Mode m) { switch ( m ) { case ON: return 1; case OFF, ON -> g(); } }');
  java('Plain',   'import k.Mode;',                    'int f(Mode m) { switch ( m ) { case ON : return 1; } }\n  int n = ON;');
  java('Lists',   'import static k.Mode.*;',           'int f(Mode m) { switch ( m ) {\n    case OFF, // first\n      ON: return 1;\n    case /* x */ ON: return 2;\n    case Mode.OFF, ON -> g();\n    case OFF -> h(ON);\n  } }\n  int g(int caseId) { return h(caseId, ON); }');
  java('Both',    'import static k.Mode.*;',           'Object n = ON;');
  write(r, 'src/m/Both.js', "foam.CLASS({ package: 'm', name: 'Both' });\n");
  model('RuleF', "'static k.Mode.*' ], ruleF: 'return x == ON;', requires: [", '');
  write(r, 'src/k/Own.js', "foam.ENUM({ package: 'k', name: 'Own', values: [ 'YES', 'NO' ],\n  javaCode: 'Own f() { return YES; }' });\n");
  model('Split', "'static k.Lim.*'",          'int n = MAX_ROWS;');
  write(r, 'src/m/SplitRefined.js', "foam.CLASS({ package: 'm', name: 'SplitRefined', refines: 'm.Split', javaImports: [ 'static q.Lim.MAX_ROWS' ] });\n");
  java('Limits',  'import static k.Lim.*;',            'int f(int m) { switch ( m ) { case MIN: return 1; } }');
  java('Named',   'import k.Lim;',                     'int n = MAX_ROWS;');
  java('Quoted',  'import k.Lim;\n// import static k.Lim.*;', 'int n = MAX_ROWS;');
  java('Another', 'import static k.Lim.*;\nimport static q.Lim.MAX_ROWS;', 'int n = MAX_ROWS;');
  java('Hides',   'import static k.Lim.*;',            'static int MAX_ROWS = 4;\n  int n = MAX_ROWS;');
  model('StarJs', "'static k.Lim.*'",         'int n = MAX_ROWS;');
  model('OneJs',  "'static k.Lim.MAX_ROWS'",  'int n = MAX_ROWS + MIN;');
  model('NamedJs', "'k.Lim'",                 'int n = MAX_ROWS;');
  model('AnotherJs', "'static k.Lim.*', 'static q.Lim.MAX_ROWS'", 'int n = MAX_ROWS;');
  model('HidesJs', "'static k.Lim.*'",        'int n = MAX_ROWS;', "constants: { MAX_ROWS: 4 }, ");
  model('HeirJs', "'static k.Lim.*'",         'int n = MAX_ROWS;', "extends: 'm.HidesJs', ");
  write(r, 'src/m/Two.js', "foam.CLASS({ package: 'm', name: 'With', javaImports: [ 'static k.Lim.*' ],\n  javaCode: 'int n = MAX_ROWS;' });\nfoam.CLASS({ package: 'm', name: 'Without', javaImports: [ 'k.Lim' ],\n  javaCode: 'int n = MAX_ROWS;' });\n");
  write(r, 'src/m/Refined.js', "foam.CLASS({ package: 'm', name: 'StarRefined', refines: 'm.StarJs',\n  javaCode: 'int o = MAX_ROWS;' });\n");
  return WorktreeIndex.open(r).then(function(idx) {
    var at = function(s) { return idx.memberReferences(s).references.map(function(x) { return x.path.slice(6) + ':' + x.line; }).join(); };
    test(at('k.Lim.MAX_ROWS') === 'One.java:2,One.java:4,OneJs.js:1,OneJs.js:2,Refined.js:2,Star.java:4,StarJs.js:2,Sub.java:4,Two.js:2',
      'member refs: a constant alone where a static import brings it in, whole, by name or through a subclass, in .java and in a model or its refinement; not in a comment, a string, as a parameter, behind a receiver, with a plain import, in the next model of the file, or where another import, the class itself or its parent has the name: ' + at('k.Lim.MAX_ROWS'));
    test(at('k.Lim.MIN') === 'Limits.java:4', 'member refs: a static import of one constant does not bring in the next, and a constant in a case is a use: ' + at('k.Lim.MIN'));
    test(at('k.Lim.size') === 'Star.java:7', 'member refs: the constant of a property too: ' + at('k.Lim.size'));
    test(at('k.Mode.ON') === 'Both.java:4,Enums.java:4,Lists.java:9,Lists.java:11,RuleF.js:1', 'member refs: an enum value too, what a case returns, behind a name that starts with case, in a .java file beside a model of its name, and the java of a ruleF: ' + at('k.Mode.ON'));
    test(idx.memberReferences('k.Own.YES').references.map(function(x) { return x.path + ':' + x.line; }).join() === 'src/k/Own.js:2', 'member refs: an enum value alone in the java of its own enum: ' + JSON.stringify(idx.memberReferences('k.Own.YES')));
    var cases = idx.memberReferences('k.Mode.ON').candidates.map(function(x) { return x.path.slice(6) + ':' + x.line + ':' + x.col + ':' + x.how; }).join();
    test(cases === 'Lists.java:6:7:case,Lists.java:7:18:case,Lists.java:8:20:case,Plain.java:4:39:case,Switch.java:4:39:case,Switch.java:4:63:case', 'member refs: an enum value in a case belongs to the enum of the switch, which is not known: a candidate, with a static import or without: ' + cases);
  });
}).then(function() {
  section('CLI - classes only a .java file declares');
  var r = makeRepo();
  write(r, 'src/a/Agent.java', 'package a;\n\npublic class Agent extends Base implements Iface {\n  void run() {}\n}\n');
  write(r, 'src/a/Sub.java', 'package a;\npublic class Sub extends Agent {}\n');
  write(r, 'src/a/Base.java', '\n\npackage a;\npublic class Base {}\n');
  write(r, 'src/b/Uses.java', 'package b;\nimport a.Agent;\nclass Uses { Agent g; }\n');
  return WorktreeIndex.open(r).then(function(idx) {
    var full = idx.definition('a.Agent'), short = idx.definition('Agent');
    test(JSON.stringify(full) === '[{"symbol":"a.Agent","kind":"java class","path":"src/a/Agent.java","line":3}]', 'definition by id: ' + JSON.stringify(full));
    test(JSON.stringify(short) === JSON.stringify(full), 'definition by short name');
    test(idx.definition('a.Base')[0].path === 'src/a/Base.js' && idx.definition('Base').length === 1, 'a class with a model and hand-written java is declared by the model, once');
    test(idx.symbols('agen').map(function(s) { return s.name + ' ' + s.kind; }).join() === 'a.Agent java class', 'symbols lists it');
    var refs = idx.references('Agent');
    test(refs.declared.path === 'src/a/Agent.java' && refs.references.some(function(x) { return x.path === 'src/b/Uses.java' && x.line === 3; }), 'references by short name: where a java file that imports it writes it');
    test(idx.hierarchy('a.Sub').supertypes.join() === 'a.Agent,a.Base' && idx.hierarchy('a.Agent').implements.join() === 'a.Iface', 'hierarchy goes up through java to the model');
    test(idx.hierarchy('a.Base').subtypes.indexOf('a.Agent') !== -1 && idx.hierarchy('a.Iface').subtypes.indexOf('a.Agent') !== -1, '... and down from the model and the interface to java');
    test(idx.definition('a.Agent.run').length === 0, 'its methods are not indexed');
    test(idx.describe('src/a/Agent.java').models[0].kind === 'java class', 'changes describes a .java file by the class it declares');
  });
}).then(function() {
  section('CLI - java that writes a class by its short name');
  var r = makeRepo();
  write(r, 'src/a/Agent.java', 'package a;\n\npublic class Agent extends Thread {\n  Agent() {}\n}\n');
  write(r, 'src/a/Near.java', 'package a;\nclass Near\n  extends Agent { String s = "Agent failed"; }\n');
  write(r, 'src/a/Base.java', 'package a;\npublic class Base extends Agent {}\n');
  write(r, 'src/a/Says.java', 'package a;\nclass Says { String s = "Agent failed"; /* Agent */ }\n');
  write(r, 'src/b/Whole.java', 'package b;\nimport a.*;\nclass Whole extends Agent {}\n');
  write(r, 'src/b/Unrelated.java', 'package b;\nclass Unrelated { Agent g; }\n');
  write(r, 'src/c/Agent.java', 'package c;\npublic class Agent {}\n');
  write(r, 'src/c/Lone.java', 'package c;\npublic class Lone {}\n');
  write(r, 'src/a/Clash.java', 'package a;\nimport c.Agent;\nclass Clash { Agent g; a.Agent full; }\n');
  // js-only models that share a name with a JDK class, and with a class that has a .java file.
  write(r, 'src/a/Js.js', "foam.CLASS({ package: 'a', name: 'String' });\nfoam.CLASS({ package: 'a', name: 'Lone' });\nfoam.CLASS({ package: 'a', name: 'Model' });\n");
  write(r, 'src/a/Mixed.java', 'package a;\nimport c.*;\nclass Mixed { String s; Lone l; Model m; }\n');
  return WorktreeIndex.open(r).then(function(idx) {
    var at = function(id) { return idx.references(id).references.map(function(x) { return x.path.slice(4) + ':' + x.line + ':' + x.col; }).join(); };
    test(at('a.Agent') === 'a/Base.java:2:27,a/Clash.java:3:24,a/Near.java:3:11,b/Whole.java:3:21',
      'refs: java of its package or that imports it whole; not its own file, a string, a comment, another package, nor the short name where another Agent is imported: ' + at('a.Agent'));
    test(at('c.Agent') === 'a/Clash.java:2:8,a/Clash.java:3:15', 'the class that is imported has the short name: ' + at('c.Agent'));
    test(at('c.Lone') === 'a/Mixed.java:3:25' && at('a.Lone') === '', 'a js-only model does not take the name from a class that has a .java file: ' + at('c.Lone') + ' | ' + at('a.Lone'));
    test(at('a.String') === '' && at('a.Model') === 'a/Mixed.java:3:33', 'nor from the JDK; any other model of the package counts: ' + at('a.String') + ' | ' + at('a.Model'));
    test(idx.hierarchy('a.Agent').subtypes.join() === 'a.Base,a.Near,b.Whole', 'subtypes: the java of a class that has a model, java beside it, and java that imports the package whole: ' + idx.hierarchy('a.Agent').subtypes);
    test(idx.hierarchy('b.Whole').supertypes.join() === 'a.Agent,Thread', 'supertypes end at a parent the index does not know, as written: ' + idx.hierarchy('b.Whole').supertypes);
    test(idx.describe('src/a/Agent.java').models[0].referencedBy.slice().sort().join() === 'src/a/Base.java,src/a/Clash.java,src/a/Near.java,src/b/Whole.java',
      'changes lists the same files: ' + idx.describe('src/a/Agent.java').models[0].referencedBy);
  });
}).then(function() {
  section('CLI - two worktrees, one store');
  process.env.FOAM_LSP_CACHE_DIR = tmp();
  var main = makeRepo();
  var wt   = path.join(tmp(), 'wt');
  git(main, [ 'worktree', 'add', '-q', '-b', 'other', wt ]);
  write(wt, 'src/a/Base.js', "foam.CLASS({\n  package: 'z',\n  name: 'Base',\n  implements: [ 'a.Iface' ],\n  methods: [\n    function stop() {}\n  ]\n});\n");
  return WorktreeIndex.open(main).then(function(a) {
    return WorktreeIndex.open(wt).then(function(b) {
      test(b.misses === 1 && b.hits === b.files.length - 1, 'the second worktree parses only the file that differs and reads the rest from the store');
      var da = a.definition('Base')[0], db = b.definition('Base')[0];
      test(da.symbol === 'a.Base' && db.symbol === 'z.Base' && da.path === db.path && b.definition('z.Base.stop')[0].line === 6,
        'the same path holding another class answers from each tree\'s own bytes');
      var at = function(idx) { return idx.references('a.Iface').references.map(function(x) { return x.path + ':' + x.line; }); };
      test(at(b).indexOf('src/a/Base.js:4') !== -1 && at(a).indexOf('src/a/Base.js:4') === -1, 'references read the asking tree\'s own text at that path');
      test(a.hierarchy('a.Sibling').supertypes.join() === 'a.Base' && b.hierarchy('a.Sibling').supertypes.length === 0,
        "Child.js is the same bytes in both trees: its short-name extends: 'Base' resolves in package a of each tree, so a tree with no a.Base gives a.Sibling no supertype");
    });
  });
}).then(function() {
  section('CLI - a class that several files declare or refine');
  var r = makeRepo();
  write(r, 'src/a/Add.js', "foam.LIB({\n  name: 'a.Base',\n  methods: [ function added() {} ]\n});\n");
  write(r, 'src/b/Two.js', "foam.CLASS({ refines: 'a.Base' });\n\nfoam.CLASS({ package: 'b', name: 'BaseRefinement', refines: 'a.Base' });\n");
  write(r, 'src/foam/lang/Prop.js', "foam.CLASS({ package: 'foam.lang', name: 'Prop', properties: [ 'hidden' ] });\n");
  write(r, 'src/a/Prop.js', "foam.CLASS({ package: 'a', name: 'Prop' });\n");
  write(r, 'src/a/Clash.js', "foam.CLASS({ package: 'a', name: 'Clash', extends: 'Prop' });\n");
  write(r, 'src/a/JProp.java', "package a;\nclass JProp extends Prop {}\n");
  write(r, 'src/b/Short.js', "foam.CLASS({ package: 'b', name: 'PropRefinement', refines: 'Prop',\n  methods: [ function f() { return this.hidden; } ] });\n");
  write(r, 'src/b/Far.js', "foam.CLASS({ package: 'b', name: 'FarRefinement', refines: 'Base' });\n");
  git(r, [ 'add', '-A' ]);   // tracked files are read in path order: Add.js before Base.js
  return WorktreeIndex.open(r).then(function(idx) {
    var base = idx.definition('a.Base')[0];
    test(base.kind === 'class' && base.path === 'src/a/Base.js', 'a CLASS declares its name, not a LIB that adds to it: ' + JSON.stringify(base));
    test(idx.definition('a.Base.go')[0].path === 'src/a/Base.js' && idx.hierarchy('a.Base').subtypes.length === 2, 'its members and subtypes are the CLASS\'s');
    test(base.refinedIn.join() === 'src/b/Two.js:1,src/b/Two.js:3', 'a class lists where it is refined, not a refinement whose short name means no class: ' + base.refinedIn);
    var prop = idx.definition('foam.lang.Prop')[0], places = idx.references('foam.lang.Prop').references.map(function(x) { return x.path + ':' + x.line; });
    test(( prop.refinedIn || [] ).join() === 'src/b/Short.js:1', 'a refinement that names a foam.lang class by its short name, from another package: ' + prop.refinedIn);
    test(! ( 'alsoIn' in prop ), 'a refinement is not listed as another foam.LIB of the name');
    test(idx.hierarchy('foam.lang.Prop').subtypes.join() === 'a.Clash' && idx.hierarchy('a.Prop').subtypes.join() === 'a.JProp',
      'a short name in a model means the foam.lang class, in java the class of its own package');
    test(idx.describe('src/foam/lang/Prop.js').models[0].referencedBy.sort().join() === 'src/a/Clash.js,src/b/Short.js', 'describe lists the files that write the class by its short name');
    test(places.indexOf('src/a/Clash.js:1') !== -1 && places.indexOf('src/b/Short.js:1') !== -1, 'references has both short names (extends, refines): ' + places);
    test(idx.memberReferences('foam.lang.Prop.hidden').references.some(function(x) { return x.path === 'src/b/Short.js' && x.line === 2 && x.how === 'this'; }),
      'this.m in a refinement by short name is a sure reference');
    test(idx.describe('src/b/Short.js').models[0].id === 'foam.lang.Prop', 'describe gives such a refinement the full id of its class');
    test(! ( 'refinedIn' in idx.definition('a.Child')[0] ), 'a class that nothing refines has no such list');
    var env = { env: Object.assign({}, process.env, { FOAM_LSP_CACHE_DIR: tmp() }) };
    var def = cp.spawnSync('node', [ CLI, '--root', r, 'def', 'BaseRefinement' ], env), got = JSON.parse(def.stdout || '[]');
    test(def.status === 0 && got.length === 1 && got[0].symbol === 'b.BaseRefinement' && got[0].refines === 'a.Base' && got[0].line === 3, 'def finds a refinement by its own name');
    test(JSON.parse(cp.spawnSync('node', [ CLI, '--root', r, 'refs', 'a.Base' ], env).stdout).declared.path === 'src/a/Base.js', 'refs names the same declaration');
  });
}).then(function() {
  section('CLI - members a refinement adds, and uses written in full');
  var r = makeRepo(), places = function(l) { return l.map(function(o) { return o.path + ':' + o.line + ' ' + o.how; }).join(); };
  write(r, 'src/a/More.js', "foam.CLASS({\n  package: 'a',\n  name: 'MoreRefinement',\n  refines: 'a.Base',\n  methods: [\n    function more() { this.more(); },\n    function go() {}\n  ]\n});\n");
  write(r, 'src/a/Text.js', "foam.LIB({ name: 'a.Text', methods: [ function pad(s) {} ] });\n");
  write(r, 'src/a/Mode.js', "foam.ENUM({ package: 'a', name: 'Mode', values: [ 'HIDDEN' ] });\n");
  write(r, 'src/b/Use.js', "foam.CLASS({ package: 'b', name: 'Use', methods: [\n  function f(x) { a.Text.pad(x.pad()); /* a.Text.pad */ },\n  function g(x) { my.a.Text.pad(x); },\n  function h() { return a.Mode.HIDDEN; }\n] });\n");
  write(r, 'src/b/Own.js', "foam.CLASS({ package: 'b', name: 'Own', methods: [\n  function near(o) { o.near(); return a.Text.id; }\n] });\n");
  write(r, 'src/a/TextId.js', "foam.CLASS({ refines: 'a.Text', properties: [ 'id' ] });\n");
  write(r, 'src/b/Full.java', "package b;\nclass Full { void f() { a.Text.pad(a.Text.padding); } }\n");
  git(r, [ 'add', '-A' ]);
  return WorktreeIndex.open(r).then(function(idx) {
    var defs = function(s) { return idx.definition(s).map(function(d) { return d.symbol + ' ' + d.path + ':' + d.line; }).join(); };
    test(defs('a.Base.more') === 'a.Base.more src/a/More.js:6' && defs('a.Child.more') === defs('a.Base.more'), 'def finds a member that a refinement adds, from a subclass too: ' + defs('a.Base.more'));
    test(defs('a.Base.go') === 'a.Base.go src/a/Base.js:6,a.Base.go src/a/More.js:7', 'a method the refinement replaces: the class\'s place, then the refinement\'s: ' + defs('a.Base.go'));
    test(idx.symbols('more').some(function(s) { return s.name === 'a.Base.more' && s.path === 'src/a/More.js'; }), 'symbols lists it with its own place');
    test(places(idx.memberReferences('a.Base.more').references) === 'src/a/More.js:6 this', 'this.more in the refinement that adds it is a sure use: ' + JSON.stringify(idx.memberReferences('a.Base.more')));
    var pad = idx.memberReferences('a.Text.pad'), hidden = idx.memberReferences('a.Mode.HIDDEN');
    test(places(pad.references) === 'src/b/Full.java:2 named,src/b/Use.js:2 named', 'a.Text.pad in full is a sure use; in java too; a comment, my.a.Text.pad and a.Text.padding are none: ' + JSON.stringify(pad.references));
    test(places(pad.candidates) === 'src/b/Use.js:2 call,src/b/Use.js:3 call', 'pad on another receiver is a candidate: ' + JSON.stringify(pad.candidates));
    var asId = idx.memberReferences('a.Text.id');
    test(asId.references.length === 0 && places(asId.candidates) === 'src/b/Own.js:2 call', 'a.Text.id in full reads the class, not its property: a candidate: ' + JSON.stringify(asId));
    test(places(idx.memberReferences('b.Own.near').candidates) === 'src/b/Own.js:2 call', 'the class\'s own file is searched for candidates, also when no file names the class');
    test(places(hidden.references) === 'src/b/Use.js:4 constant' && hidden.candidates.length === 0, 'an enum value in full is listed once: ' + JSON.stringify(hidden));
  });
}).then(function() {
  section('CLI - the functions of a foam.LIB');
  var r = makeRepo(), at = function(d) { return d.symbol + ' ' + d.path + ':' + d.line; };
  write(r, 'src/a/Add.js', "foam.LIB({\n  name: 'a.Base',\n  methods: [\n    function added() {},\n    function go() {}\n  ]\n});\n");
  write(r, 'src/a/util1.js', "foam.LIB({\n  name: 'a.util',\n  methods: [\n    function first() {},\n    function both() {}\n  ]\n});\n");
  write(r, 'src/a/util2.js', "\nfoam.LIB({\n  name: 'a.util',\n  methods: [\n    function both() {},\n    function second() { this.both(); }\n  ],\n  constants: { Strict: 1 }\n});\n");
  write(r, 'src/a/Whole.js', "foam.CLASS({ package: 'a', name: 'Whole', methods: [ function go(e) { e.x.y; return Object.keys(a.util); } ] });\n");
  write(r, 'src/a/Consts.js', "foam.CLASS({ package: 'a', name: 'Consts', methods: [ function go() { return a.util.Strict + a.util.MADE; } ] });\n");
  write(r, 'src/a/Calls.js', "// a.util.second()\nfoam.CLASS({ package: 'a', name: 'Calls', methods: [ function go() {\n  a.util.second(); a.util.deep.Foo.create();\n} ] });\n");
  write(r, 'src/a/Silent.js', "foam.CLASS({ package: 'a', name: 'Silent', methods: [ function go(x) { x.second(); } ] });\n");
  git(r, [ 'add', '-A' ]);   // tracked files are read in path order: Add.js before Base.js
  return WorktreeIndex.open(r).then(function(idx) {
    var defs = function(s) { return idx.definition(s).map(at).join(); };
    test(defs('a.util.first') === 'a.util.first src/a/util1.js:4' && defs('a.util.second') === 'a.util.second src/a/util2.js:6', 'a LIB in two files: def finds the functions of each, in its own file: ' + defs('a.util.second'));
    test(defs('util.both') === 'a.util.both src/a/util1.js:5,a.util.both src/a/util2.js:5', 'a function that both files declare is at both places: ' + defs('util.both'));
    test(idx.symbols('second').map(function(s) { return s.name + ' ' + s.path + ':' + s.line; }).join() === 'a.util.second src/a/util2.js:6', 'symbols lists it with its own place');
    test(defs('a.Base.added') === 'a.Base.added src/a/Add.js:4' && defs('a.Child.added') === defs('a.Base.added'), 'a LIB beside a CLASS of its name: def finds its functions, from a subclass too: ' + defs('a.Base.added'));
    test(defs('a.Base.go') === 'a.Base.go src/a/Base.js:6,a.Base.go src/a/Add.js:5' && defs('a.Child.go') === defs('a.Base.go'), 'a name that the CLASS and the LIB both declare: the CLASS\'s place is first: ' + defs('a.Base.go'));
    var lib = idx.definition('a.util')[0], uses = idx.references('a.util').references.map(function(o) { return o.path + ':' + o.line; }).join();
    test(lib.path === 'src/a/util1.js' && lib.alsoIn.join() === 'src/a/util2.js:2', 'def of a LIB in two files lists the other place: ' + JSON.stringify(lib));
    test(idx.definition('a.Base')[0].alsoIn.join() === 'src/a/Add.js:1' && ! idx.definition('a.Child')[0].alsoIn, 'def of a CLASS lists the LIB of its name, and a class with none has no alsoIn');
    test(uses === 'src/a/Calls.js:3,src/a/Consts.js:1,src/a/Consts.js:1,src/a/Whole.js:1', 'refs of a LIB with a lower-case name: where a member of it is written, a capitalized constant and its whole name too, not a comment or a class of its package: ' + uses);
    test(! idx.references('a.util.deep').references.length, 'a package that no LIB declares has no references');
    test(idx.describe('src/a/util1.js').models[0].referencedBy.sort().join() === 'src/a/Calls.js,src/a/Consts.js,src/a/Whole.js', 'describe counts the files that use such a LIB');
    var both = idx.memberReferences('a.util.both'), second = idx.memberReferences('a.util.second');
    test(both.references.map(function(o) { return o.path + ':' + o.line + ' ' + o.how; }).join() === 'src/a/util2.js:6 this', 'refs counts this.both() in the second file of the LIB as sure: ' + JSON.stringify(both));
    test(second.declared.path === 'src/a/util2.js' && second.references.map(function(o) { return o.path + ':' + o.line + ' ' + o.how; }).join() === 'src/a/Calls.js:3 named' && ! second.candidates.length,
      'refs of a LIB with a lower-case name searches the files that write the function in full, comments left out: ' + JSON.stringify(second));
  });
}).then(function() {
  section('CLI - command line');
  var r = makeRepo();
  var run = function(args) { return cp.spawnSync('node', [ CLI, '--root', r ].concat(args), { env: Object.assign({}, process.env, { FOAM_LSP_CACHE_DIR: tmp() }) }); };
  var def = run([ 'def', 'a.Base' ]);
  test(def.status === 0 && JSON.parse(def.stdout)[0].line === 1, 'def prints JSON and exits 0');
  write(r, 'src/c/Base.js', "foam.CLASS({ package: 'c', name: 'Base', methods: [ function go() {} ] });\n");
  var amb = run([ 'refs', 'Base.go' ]);
  test(amb.status === 2 && JSON.parse(amb.stdout).length === 2, 'refs Short.member that two classes declare exits 2 and lists both');
  fs.unlinkSync(path.join(r, 'src/c/Base.js'));
  write(r, 'src/c/Child.js', "foam.CLASS({ package: 'c', name: 'Child', extends: 'a.Base' });\n");
  var inh = run([ 'refs', 'Child.go' ]);
  test(inh.status === 0 && JSON.parse(inh.stdout).symbol === 'a.Base.go', 'refs Short.member where two classes of that name inherit one member answers it');
  fs.unlinkSync(path.join(r, 'src/c/Child.js'));
  test(run([ 'refs', 'a.Base.SOME_CONSTANT' ]).status === 3, 'refs of an uppercase member of a known class (what a CLASS constant looks like, not indexed) exits 3, not "nothing found"');
  test(run([ 'refs', 'Bases' ]).status === 1, 'refs of a dotless name nothing declares exits 1, even when it is a class name plus a letter');
  write(r, 'src/a/lib.js', "foam.LIB({ name: 'a', methods: [] });\n");
  write(r, 'src/a/Uses.java', "import a.Ext;\nclass Uses {}\n");
  var ext = run([ 'refs', 'a.Ext' ]);
  test(ext.status === 0 && JSON.parse(ext.stdout).references.length === 1, 'refs of a class id under a recorded id (a LIB) answers its references, not exit 3');
  write(r, 'src/c/Base.js', "foam.CLASS({ package: 'c', name: 'Base', methods: [ function go() {} ] });\n");
  write(r, 'src/d/Base.js', "foam.CLASS({ package: 'd', name: 'Base', extends: 'c.Base' });\n");
  var three = run([ 'refs', 'Base.go' ]);
  test(three.status === 2 && JSON.parse(three.stdout).length === 2, 'the ambiguity listing names each member once: three classes, two members');
  [ 'src/a/lib.js', 'src/a/Uses.java', 'src/c/Base.js', 'src/d/Base.js' ].forEach(function(p) { fs.unlinkSync(path.join(r, p)); });
  write(r, 'src/a/root.js', "foam.LIB({ name: 'root', methods: [ function go() {} ] });\n");
  write(r, 'src/a/rootUse.js', "root.go(); a.pack.run();\n");
  test(run([ 'refs', 'root' ]).status === 3 && run([ 'refs', 'root.go' ]).status === 0, 'refs of a LIB with no dot in its name exits 3, not an empty list; its function is found');
  test(JSON.parse(run([ 'refs', 'root.go' ]).stdout).references.map(function(o) { return o.path + ' ' + o.how; }).join() === 'src/a/rootUse.js named', 'the function of such a LIB is found by the text of the files');
  test(run([ 'refs', 'a.pack' ]).status === 3, 'refs of a package exits 3, also when a file writes a lower-case name after it');
  fs.unlinkSync(path.join(r, 'src/a/root.js'));
  fs.unlinkSync(path.join(r, 'src/a/rootUse.js'));
  test(run([ 'def', 'a.Nope' ]).status === 1, 'nothing found exits 1');
  test(run([ 'refs', 'a.Nope' ]).status === 1, 'refs with no declaration and no reference exits 1');
  write(r, 'src/b/Base.js', "foam.CLASS({ package: 'b', name: 'Base' });\n");
  var amb = run([ 'refs', 'Base' ]);
  test(amb.status === 2 && JSON.parse(amb.stdout).map(function(d) { return d.symbol; }).sort().join() === 'a.Base,b.Base', 'refs on a short name two classes share lists both and exits 2');
  test(run([ 'hierarchy', 'Base' ]).status === 2, 'so does hierarchy');
  fs.unlinkSync(path.join(r, 'src/a/Iface.js'));
  var del = JSON.parse(run([ 'changes' ]).stdout || '[]').filter(function(c) { return c.path === 'src/a/Iface.js'; })[0];
  test(del && del.deleted && del.models[0].id === 'a.Iface', 'changes lists a deleted file with what it defined, read from git on an empty cache');
  test(run([ 'hover', 'a.Base' ]).status === 3, 'a question that needs the registry exits 3 and names the MCP tool');
  test(run([ 'refs', 'a.Base.go' ]).status === 0 && run([ 'refs', 'a.Base.nope' ]).status === 3, 'usages of a declared member are answered by name; a member nothing declares exits 3');
  test(/^a\.Base\.nope names no member/.test(run([ 'refs', 'a.Base.nope' ]).stderr), 'and says so');
  test(run([]).status === 2, 'no command is a usage error');
  var ch = JSON.parse(run([ 'changes' ]).stdout || '[]');
  test(Array.isArray(ch), 'changes with no path reads the files that differ from HEAD');
}).then(function() {
  section('CLI - fact store prune and compaction');
  process.env.FOAM_LSP_CACHE_DIR = tmp();
  var r = makeRepo(), wt = path.join(tmp(), 'wt'), S;
  git(r, [ 'worktree', 'add', '-q', '-b', 'side', wt ]);
  write(wt, 'src/a/Iface.js', BASE[2] + '// side\n');
  git(wt, [ 'add', '-A' ]); git(wt, [ 'commit', '-qm', 'side' ]);
  write(r, 'src/a/Base.js', BASE[0] + '// edited in place\n');   // the old Base.js blob lives on nowhere
  git(r, [ 'add', '-A' ]); git(r, [ 'commit', '-qm', 'edit' ]);
  var m0, gone = path.join(tmp(), 'Gone.js');
  fs.writeFileSync(gone, '// bytes no worktree holds\n');
  return Promise.all([ manifestLib.manifest({ project: r, foam3: r }), manifestLib.owner(r) ]).then(function(got) {
    m0 = got[0]; S = factStore.storeFile(got[1].common);
    var dir = path.dirname(S), mine = S.slice(S.lastIndexOf('-')), month = new Date(Date.now() - 30 * 864e5);
    var stores = { oldMine: 'facts-000000000000' + mine, mineNew: 'facts-111111111111' + mine, unnamed: 'facts-000000000000.jsonl', leftover: path.basename(S) + '.123.tmp', oldTmp: path.basename(S) + '.tmp', otherRepo: 'facts-000000000000-0123456789ab.jsonl', otherRepoNew: 'facts-111111111111-0123456789ab.jsonl', oldRows: 'infer-000000000000-rows.json', oldFacts: 'infer-000000000000-facts.json', rowsNew: 'infer-111111111111-rows.json' };
    fs.mkdirSync(dir, { recursive: true });
    Object.keys(stores).forEach(function(k) {
      stores[k] = path.join(dir, stores[k]);
      fs.writeFileSync(stores[k], '{"k":"x","f":{}}\n');
      if ( ! /New$/.test(k) ) fs.utimesSync(stores[k], month, month);
    });
    return factStore.factsFor(m0.concat([ { path: 'src/a/Gone.js', abs: gone, sha: 'dead' } ]), S).then(function() {
      return manifestLib.owner(r).then(WorktreeIndex.liveKeys);
    }).then(function(keys) {
      var res = factStore.prune(S, keys);
      test(res.dropped === 1 && res.kept === 6 && res.bytesAfter < res.bytesBefore, 'prune drops the facts no live worktree holds (' + JSON.stringify(res) + ')');
      test(res.oldStoresRemoved === 7 && ! fs.existsSync(stores.oldRows) && ! fs.existsSync(stores.oldFacts) && ! fs.existsSync(stores.oldTmp) && ! fs.existsSync(stores.oldMine) && ! fs.existsSync(stores.unnamed) && ! fs.existsSync(stores.otherRepo) && ! fs.existsSync(stores.leftover),
        'prune removes every other store unused for a week: another version, another repository, unnamed, a killed rewrite\'s .tmp, an inference result');
      test(fs.existsSync(stores.rowsNew) && fs.existsSync(stores.mineNew) && fs.existsSync(stores.otherRepoNew), '... and keeps the ones used this week');
      return WorktreeIndex.open(r);
    });
  }).then(function(idx) {
    test(idx.misses === 0, 'a live worktree still parses nothing after a prune');
    var lines = fs.readFileSync(S, 'utf8').split('\n').filter(Boolean);
    fs.writeFileSync(S, lines.concat(lines).join('\n') + '\n');   // two cold runs at once
    return factStore.factsFor(m0, S).then(function(res) {
      test(res.misses === 0 && fs.readFileSync(S, 'utf8').split('\n').filter(Boolean).length === lines.length, 'a store with twice as many lines as keys is compacted on load');
      var month = new Date(Date.now() - 30 * 864e5);
      fs.utimesSync(S, month, month);
      return factStore.factsFor(m0, S);
    }).then(function(res) {
      test(res.misses === 0 && fs.statSync(S).mtimeMs > Date.now() - 60000, 'a run that only reads touches the store, so another prune sees it in use');
      var lines = fs.readFileSync(S, 'utf8');
      fs.writeFileSync(S, lines + lines);   // due a compaction
      fs.chmodSync(path.dirname(S), 0o555);
      write(r, 'src/a/Base.js', BASE[0] + '// a miss to append\n');
      return manifestLib.manifest({ project: r, foam3: r }).then(function(m1) {
        return factStore.factsFor(m1, S).then(function(res) { return res; }, function(e) { return e; });
      });
    }).then(function(res) {
      fs.chmodSync(path.dirname(S), 0o755);
      test(res && res.byPath && res.misses === 1, 'a store in a folder it cannot write still answers (' + ( res && res.message || 'ok' ) + ')');
      fs.chmodSync(S, 0o000);
      return factStore.factsFor(m0, S).then(function(res) { return res; }, function(e) { return e; });
    }).then(function(res) {
      fs.chmodSync(S, 0o644);
      test(res && res.byPath && res.hits === 0, 'a store it cannot read is answered as empty (' + ( res && res.message || 'ok' ) + ')');
      var pr = factStore.prune(S, new Set());
      test(pr.dropped === 0 && pr.kept > 0, 'a prune that no live worktree answered keeps the store');
      var dir = tmp(), same = path.join(dir, 'Same.js'), edited = path.join(dir, 'Edited.js'), other = path.join(dir, 'Other.js');
      fs.writeFileSync(same, "foam.CLASS({ package: 'd', name: 'Same' });\n");
      fs.writeFileSync(edited, "foam.CLASS({ package: 'd', name: 'Edited' });\n");
      fs.writeFileSync(other, "foam.CLASS({ package: 'd', name: 'Other' });\n");
      var sha = git(dir, [ 'hash-object', same ]).trim(), osha = git(dir, [ 'hash-object', other ]).trim();
      var dirOld = tmp(), S9 = path.join(dirOld, 'facts-a-b.jsonl'), old9 = path.join(dirOld, 'facts-c-d.jsonl'), month = new Date(Date.now() - 30 * 864e5);
      fs.writeFileSync(S9, '{"k":"a","f":{}}\n'); fs.writeFileSync(old9, '{"k":"b","f":{}}\n'); fs.utimesSync(old9, month, month);
      fs.chmodSync(dirOld, 0o555);
      var p9; try { p9 = factStore.prune(S9, new Set([ 'a' ])); } catch ( e ) { p9 = e; }
      fs.chmodSync(dirOld, 0o755);
      test(p9 && p9.oldStoresRemoved === 0 && fs.existsSync(old9), 'prune skips a store it may not delete instead of failing (' + ( p9 && p9.message || 'ok' ) + ')');
      return factStore.factsFor([
        { path: 'src/d/One.js', abs: same, sha: sha }, { path: 'src/d/Two.js', abs: same, sha: sha },
        { path: 'src/d/Gone.js', abs: path.join(dir, 'gone.js'), sha: 'f'.repeat(40) },
        { path: 'src/d/Saved.js', abs: edited, sha: osha }, { path: 'src/d/Twin.js', abs: other, sha: osha },
        { path: 'src/d/Vanished.js', abs: path.join(dir, 'vanished.js'), sha: 'c'.repeat(40) }, { path: 'src/d/Left.js', abs: other, sha: 'c'.repeat(40) }
      ], path.join(dir, 'facts-s-s.jsonl'));
    }).then(function(res) {
      var ids = function(p) { return ( res.byPath.get(p) || { m: [] } ).m.map(function(m) { return m.id; }).join(); };
      test(res.byPath.has('src/d/One.js') && ids('src/d/Two.js') === 'd.Same', 'two files with the same bytes share one extraction');
      test(! res.byPath.has('src/d/Gone.js'), 'a file gone since the manifest is skipped, not a failed call');
      test(ids('src/d/Saved.js') === 'd.Edited' && ids('src/d/Twin.js') === 'd.Other', 'a twin whose sibling was saved meanwhile is read on its own');
      test(! res.byPath.has('src/d/Vanished.js') && ids('src/d/Left.js') === 'd.Other', 'a twin whose sibling vanished meanwhile is read on its own');
      // A project in a subfolder of its repository: each worktree's copy of that folder is read.
      var repo = tmp(), app = path.join(repo, 'app'), wt = path.join(tmp(), 'wt');
      git(repo, [ 'init', '-q' ]); git(repo, [ 'config', 'user.email', 't@t' ]); git(repo, [ 'config', 'user.name', 't' ]);
      write(app, 'src/foam.js', ''); write(app, 'src/a/Base.js', BASE[0]);
      git(repo, [ 'add', '-A' ]); git(repo, [ 'commit', '-qm', 'init' ]); git(repo, [ 'worktree', 'add', '-q', '-b', 'w', wt ]);
      return manifestLib.owner(app).then(function(o) {
        return Promise.all([ WorktreeIndex.liveKeys(o), WorktreeIndex.open(app) ]).then(function(g) { return { o: o, keys: g[0], idx: g[1] }; });
      });
    }).then(function(got) {
      test(got.o.rel === 'app' && got.keys.size === 2, 'a project in a subfolder: prune reads that folder in every worktree (' + got.keys.size + ' keys)');
      test(got.idx.store === factStore.storeFile(path.join(got.o.common, 'app')) && got.idx.store !== factStore.storeFile(got.o.common), '... and has a store of its own, apart from another project of the same repository');
    });
  });
}).then(function() {
  section('CLI - one daemon per worktree, early start only for the main checkout');
  test(daemon.socketPath('/a/app') !== daemon.socketPath('/a/app-feature'), 'the daemon socket is keyed by the project root');
  var main = makeRepo();
  var wt = path.join(tmp(), 'wt');
  git(main, [ 'worktree', 'add', '-q', '-b', 'b', wt ]);
  test(mcp.isMainCheckout(main) && ! mcp.isMainCheckout(wt) && ! mcp.isMainCheckout(os.tmpdir() + '/nope'), 'the main checkout is told apart from a linked worktree');
  test(mcp.isMainCheckout(path.join(main, 'src')) && ! mcp.isMainCheckout(path.join(wt, 'src')), '... for a project in a subdirectory of the repository too');
}).catch(function(e) {
  test(false, 'cli tests threw - ' + ( e && e.stack ? e.stack : e ));
}).then(function() {
  if ( cacheWas === undefined ) delete process.env.FOAM_LSP_CACHE_DIR; else process.env.FOAM_LSP_CACHE_DIR = cacheWas;
}); });

// The install check's advice for a clone that is not auto-updated, run on a copy of it.
(function() {
  section('doctor - fixing a clone that is never auto-updated');
  var clone = tmp(), repo = path.join(__dirname, '..');
  [ 'bin', 'lib' ].forEach(function(d) { fs.cpSync(path.join(repo, d), path.join(clone, d), { recursive: true }); });
  git(clone, [ 'init', '-q' ]); git(clone, [ 'config', 'user.email', 't@t' ]); git(clone, [ 'config', 'user.name', 't' ]);
  git(clone, [ 'checkout', '-q', '-b', 'other' ]);
  git(clone, [ 'add', '-A' ]); git(clone, [ 'commit', '-qm', 'init' ]);
  var advice = function() {
    var r = cp.spawnSync(process.execPath, [ path.join(clone, 'bin', 'doctor.js'), '--root', clone, '--no-server' ], { encoding: 'utf8' });
    return ( /never auto-updated\n +fix: (.*)/.exec(r.stdout) || [ '', r.stdout + r.stderr ] )[1];
  };
  var clean = advice();
  test(/checkout main/.test(clean) && clean.indexOf('stash') === -1, 'a clone with no changes is not told to stash: ' + clean);
  write(clone, 'new.txt', 'x');
  var dirty = advice();
  test(/ status, then .* stash -u and .*checkout main/.test(dirty), 'a clone with a new file is told to look, then stash it too: ' + dirty);
})();

// Which project a config answers for, in each form an agent accepts, and what a broken pom.js prints.
(function() {
  section('doctor - the project a config names');
  var app = tmp(), other = tmp(), server = path.join(__dirname, '..', 'editors', 'mcp', 'server.js');
  write(app, 'pom.js', "foam.POM({ name: 'app' });\n");
  var doctor = function(more) {
    var r = cp.spawnSync(process.execPath, [ path.join(__dirname, '..', 'bin', 'doctor.js'), '--root', app ].concat(more), {
      // test/mcp.js sets a 200 ms limit while it loads, in this process when both groups run.
      cwd: other, encoding: 'utf8', timeout: 60000, env: Object.assign({}, process.env, { FOAM3_ROOT: h.roots.foam3, FOAM_LSP_REQUEST_TIMEOUT_MS: '' }) });
    return r.stdout + r.stderr;
  };
  [ [ app, true ], [ '.', true ], [ '${PWD}', true ], [ other, false ], [ path.join(app, 'gone'), false ] ].forEach(function(c) {
    write(app, '.mcp.json', JSON.stringify({ mcpServers: { 'foam-lsp': { command: 'node', args: [ server ], env: { FOAM_PROJECT_ROOT: c[0] } } } }));
    var out = doctor([ '--no-server' ]);
    test(/answers for another project/.test(out) !== c[1] && /MCP registered in/.test(out) === c[1],
      'FOAM_PROJECT_ROOT ' + c[0] + ( c[1] ? ' is this project' : ' is another project' ) + ', got: ' + ( /.*\.mcp\.json.*/.exec(out) || [ out ] )[0].slice(6));
  });
  fs.unlinkSync(path.join(app, '.mcp.json'));
  [ 'env = { FOAM_PROJECT_ROOT = "' + other + '" }', '[mcp_servers.foam-lsp.env]\nFOAM_PROJECT_ROOT = "' + other + '"' ].forEach(function(env) {
    write(app, '.codex/config.toml', '[mcp_servers.foam-lsp]\ncommand = "node"\nargs = ["' + server + '"]\n' + env + '\n');
    test(/config\.toml answers for another project/.test(doctor([ '--no-server' ])), 'config.toml for another project is told: ' + env);
  });
  fs.unlinkSync(path.join(app, '.codex/config.toml'));
  [ [ '.mcp.json', '${CLAUDE_PROJECT_DIR}', 'FAIL' ], [ '.codex/config.toml', '${PWD}', 'FAIL' ], [ '.mcp.json', '${FOAM_NO_SUCH}', 'warn' ], [ '.mcp.json', '${CLAUDE_PROJECT_DIR:-.}', 'ok' ],
    [ '.cursor/mcp.json', '${someFolder}', 'ok' ], [ '.gemini/settings.json', '${FOAM_NO_SUCH}', 'ok' ], [ '.pi/mcp.json', '${FOAM_NO_SUCH}', 'ok' ], [ '.pi/mcp.json', '${FOAM_NO_SUCH}/x', 'FAIL' ] ].forEach(function(c) {
    write(app, c[0], /toml$/.test(c[0]) ? '[mcp_servers.foam-lsp]\nargs = ["' + server + '"]\nenv = { FOAM_PROJECT_ROOT = "' + c[1] + '" }\n' :
      JSON.stringify({ mcpServers: { 'foam-lsp': { command: 'node', args: [ server ], env: { FOAM_PROJECT_ROOT: c[1] } } } }));
    var got = doctor([ '--no-server' ]).split('\n').filter(function(l) { return l.indexOf(c[0]) !== -1; });
    test(got.length === 1 && got[0].indexOf(c[2] + ' ') === 0, c[0] + ' with FOAM_PROJECT_ROOT ' + c[1] + ': ' + c[2] + ', got: ' + got.join(' | '));
    fs.unlinkSync(path.join(app, c[0]));
  });
  [ '[projects."/x/foam-lsp"]\ntrust_level = "trusted"\n', '[mcp_servers.other]\ncommand = "/x/foam-lsp/run"\n', '[mcp_servers.other]\nargs = [\n  "foam-lsp.js",\n]\n' ].forEach(function(text) {
    write(app, '.codex/config.toml', text);
    var out = doctor([ '--no-server' ]);
    test(/no foam-lsp entry/.test(out) && ! /in a form this check/.test(out), 'foam-lsp in a path is no entry: ' + text + ', got: ' + out);
  });
  fs.unlinkSync(path.join(app, '.codex/config.toml'));
  write(app, 'pom.js', "foam.POM({ name: 'app', files: [ });\n");
  var broken = doctor([]);
  test(/Error Loading: .*pom\.js/.test(broken) && /SyntaxError/.test(broken), 'a broken pom.js is named with its error, got: ' + broken.slice(broken.indexOf('server:')));
})();

// A config that install.sh cannot rewrite whole is left byte for byte, and the check does not call it empty.
(function() {
  var app = tmp(), home = tmp(), repo = path.join(__dirname, '..');
  write(app, 'pom.js', "foam.POM({ name: 'app' });\n");
  var server = path.join(repo, 'editors', 'mcp', 'server.js');
  var env = Object.assign({}, process.env, { HOME: home, FOAM_PROJECT_ROOT: app, FOAM3_ROOT: h.roots.foam3 });
  var install = function() {
    return cp.spawnSync('bash', [ path.join(repo, 'editors', 'mcp', 'install.sh') ].concat(Array.from(arguments)), { encoding: 'utf8', timeout: 60000, env: env });
  };
  var doctor = function() {
    return cp.spawnSync(process.execPath, [ path.join(repo, 'bin', 'doctor.js'), '--root', app, '--no-server' ], { encoding: 'utf8', timeout: 60000, env: env }).stdout;
  };
  var read = function(rel) { return fs.readFileSync(path.join(app, rel), 'utf8'); };

  section('install.sh - a config it cannot rewrite whole');
  var toml = '.codex/config.toml';
  [
    [ 'claude', '.mcp.json', '{ "mcpServers": { "mine": {} }, }\n' ],
    [ 'gemini', '.gemini/settings.json', '{\n  // mine\n  "theme": "x"\n}\n' ],
    [ 'cursor', '.cursor/mcp.json', '{ "mcpServers": {} } /* mine */\n' ],
    [ 'pi', '.pi/mcp.json', '[ "mine" ]\n' ],
    [ 'codex', toml, '[mcp_servers.foam-lsp]\ncommand = "node" # mine\n' ],
    [ 'codex', toml, 'mcp_servers.foam-lsp.command = "node"\n' ],
    [ 'codex', toml, '[mcp_servers]\nfoam-lsp = { command = "node" }\n' ],
    [ 'codex', toml, '["mcp_servers"."foam-lsp"]\ncommand = "node"\n' ]
  ].forEach(function(c) {
    write(app, c[1], c[2]);
    var r = install(c[0]);
    test(r.status !== 0 && read(c[1]) === c[2] && /by hand/.test(r.stderr),
      c[1] + ' is left as it was: ' + JSON.stringify(c[2]) + ', exit ' + r.status + ' ' + r.stderr);
    fs.unlinkSync(path.join(app, c[1]));
  });
  [ '', '\uFEFF{ "theme": "x" }' ].forEach(function(text) {
    write(app, '.mcp.json', text);
    var r = install('claude'), got = r.status === 0 && JSON.parse(read('.mcp.json'));
    test(got && got.mcpServers['foam-lsp'] && ( ! text || got.theme === 'x' ), 'an empty file or one with a BOM is merged: ' + r.stderr);
  });
  fs.unlinkSync(path.join(app, '.mcp.json'));
  write(app, toml, '\uFEFF[mcp_servers."foam-lsp"]\n# about foam\ncommand = "old"\n\n# about other\n[mcp_servers.other]\ncommand = "o"\n');
  var r = install('codex'), got = read(toml);
  test(r.status === 0 && /# about foam/.test(got) && /# about other\n\[mcp_servers\.other\]/.test(got) && got.split('foam-lsp]').length === 2 && got.indexOf('"old"') === -1,
    'the old Codex table is replaced and comment lines are kept: ' + got + r.stderr);
  write(app, toml, '[mcp_servers.other]\nargs = [\n  "foam-lsp.js",\n]\n');
  r = install('codex');
  test(r.status === 0 && /\[mcp_servers\.foam-lsp\]/.test(read(toml)), 'foam-lsp in a path of another server does not stop it: ' + r.stderr);
  write(app, toml, '[mcp_servers.foam-lsp]\ncommand = "old"\nstartup_timeout_sec = 60\nenv.FOAM3_ROOT = "/f"\nenv.FOAM_PROJECT_ROOT = "/old"\nargs = [\n  "--port=3"\n]\n\n  [mcp_servers.other]\n  command = "o"\n');
  r = install('codex');
  test(r.status === 0 && /\[mcp_servers\.other\]\n  command = "o"/.test(read(toml)), 'a table with an indented header after it is kept: ' + read(toml));
  test(/startup_timeout_sec = 60/.test(r.stderr) && /env\.FOAM3_ROOT = "\/f"/.test(r.stderr) && ! /command = "old"|\/old|--port/.test(r.stderr), 'a setting the new table does not have is named: ' + r.stderr);
  [ [ 'env = { FOAM_PROJECT_ROOT = "/old" }', null ],
    [ 'env = { "FOAM_PROJECT_ROOT" = "/old", FOAM3_ROOT = "/f" }', 'FOAM3_ROOT = "/f"' ],
    [ "env = { FOAM3_ROOT = '/f', FOAM_PROJECT_ROOT = '/old' }", "FOAM3_ROOT = '/f'" ],
    [ 'env = { FOAM_PROJECT_ROOT_2 = "/f" }', 'FOAM_PROJECT_ROOT_2 = "/f"' ],
    [ 'env = { N = 1, FOAM3_ROOT = "/f" }', 'env = { N = 1, FOAM3_ROOT = "/f" }' ]
  ].forEach(function(c) {
    write(app, toml, '[mcp_servers.foam-lsp]\ncommand = "old"\n' + c[0] + '\n');
    r = install('codex');
    test(r.status === 0 && ! /\/old/.test(r.stderr) && ( c[1] ? r.stderr.indexOf('\n      ' + c[1] + '\n') !== -1 : ! /add back/.test(r.stderr) ), 'of an inline env only what the new table lacks is named: ' + c[0] + ', got: ' + r.stderr);
  });
  fs.unlinkSync(path.join(app, toml));
  write(app, '.mcp.json', JSON.stringify({ mcpServers: { 'foam-lsp': { command: 'old', args: [ 'old.js' ], timeout: 9, env: { FOAM3_ROOT: '/f', FOAM_PROJECT_ROOT: '/old' } } } }));
  r = install('claude');
  got = JSON.parse(read('.mcp.json')).mcpServers['foam-lsp'];
  test(got.command === 'node' && got.args.join() === server && got.timeout === 9 && got.env.FOAM3_ROOT === '/f' && fs.realpathSync(got.env.FOAM_PROJECT_ROOT) === fs.realpathSync(app),
    'an old entry points here and keeps its own settings: ' + JSON.stringify(got));
  write(app, '.gemini/settings.json', JSON.stringify({ mcpServers: { 'foam-lsp': { httpUrl: 'http://x', headers: {} } } }));
  r = install('gemini');
  got = JSON.parse(read('.gemini/settings.json')).mcpServers['foam-lsp'];
  test(got.command === 'node' && ! ( 'httpUrl' in got ) && ! ( 'headers' in got ), 'an entry for a server at a url is replaced: ' + JSON.stringify(got));
  fs.unlinkSync(path.join(app, '.gemini/settings.json'));
  fs.renameSync(path.join(app, '.mcp.json'), path.join(app, 'real.json'));
  fs.chmodSync(path.join(app, 'real.json'), 0o640);
  fs.symlinkSync('real.json', path.join(app, '.mcp.json'));
  r = install('claude');
  test(r.status === 0 && fs.lstatSync(path.join(app, '.mcp.json')).isSymbolicLink() && ( fs.statSync(path.join(app, 'real.json')).mode & 0o777 ) === 0o640 &&
    ! fs.readdirSync(app).some(function(f) { return /\.foam-lsp\./.test(f); }), 'a linked config stays a link with its mode, and no copy is left: ' + fs.readdirSync(app) + r.stderr);
  fs.unlinkSync(path.join(app, 'real.json'));
  fs.unlinkSync(path.join(app, '.mcp.json'));
  write(app, '.mcp.json', '{ // mine\n}');
  r = install('claude', 'cursor');
  test(r.status === 1 && /not installed for: claude\n/.test(r.stderr) && /foam-lsp/.test(read('.cursor/mcp.json')), 'an agent whose config is refused does not stop the next: ' + r.stderr);
  fs.unlinkSync(path.join(app, '.mcp.json'));
  fs.unlinkSync(path.join(app, '.cursor/mcp.json'));

  section('doctor - configs read as their agent reads them');
  var entry = function(arg) { return JSON.stringify({ mcpServers: { 'foam-lsp': { command: 'node', args: [ arg ] } } }); };
  var one = function(rel, text, want, what) {
    write(app, rel, text);
    var out = doctor();
    test(want.test(out) && ! /no foam-lsp entry/.test(out), what + ', got: ' + out);
    fs.unlinkSync(path.join(app, rel));
  };
  one('.mcp.json', '{ "mcpServers": {}, }', /FAIL  \.mcp\.json does not parse/, 'a broken file is told once, with no advice to overwrite it');
  one('.gemini/settings.json', '{\n  // mine\n  "u": "http://x", /* c */ ' + entry(server).slice(1), /MCP registered in \.gemini/, 'Gemini CLI settings may hold comments');
  fs.symlinkSync(path.join(repo, 'editors'), path.join(home, 'editors'));
  one('.mcp.json', entry('${HOME}/editors/mcp/server.js'), /MCP registered in \.mcp/, 'a variable in args is filled in');
  one('.mcp.json', entry('${FOAM_NO_SUCH:-' + repo + '}/editors/mcp/server.js'), /MCP registered in \.mcp/, 'a default is filled in');
  one('.mcp.json', entry('${CLAUDE_PROJECT_DIR}/pom.js/server.js'), /FAIL  \.mcp\.json points at a missing server: \$\{CLAUDE_PROJECT_DIR\}/, 'Claude Code does not fill in CLAUDE_PROJECT_DIR when it reads the config');
  one('.cursor/mcp.json', entry('${userHome}/editors/mcp/server.js'), /MCP registered in \.cursor/, 'Cursor has the home folder by another name');
  one(toml, '[mcp_servers]\nfoam-lsp = { command = "node", args = [ "' + server + '" ] }\n', /names foam-lsp in a form this check does not read/, 'a form of config.toml the check does not read is told');
  [ 'mcp_servers.foam-lsp.command = "x"\n', 'mcp_servers = { a = { command = "x" }, "foam-lsp" = { command = "x" } }\n', '[mcp_servers.foam-lsp]\ncommand = "foam-lsp-mcp"\n',
    '["mcp_servers"."foam-lsp"]\ncommand = "x"\n' ].forEach(function(text) {
    one(toml, text, /names foam-lsp in a form this check does not read/, 'so is ' + text);
  });
  one(toml, "[mcp_servers.foam-lsp]\nenabled_tools = [ 'a' ]\nargs = [\n  # the server\n  '" + server + "',\n]\n", /MCP registered in \.codex/,
    'config.toml with args over several lines in single quotes');
  write(app, '.mcp.json', entry(server));
  fs.chmodSync(path.join(app, '.mcp.json'), 0);
  // root reads any file
  if ( process.getuid && process.getuid() !== 0 ) {
    test(/\.mcp\.json cannot be read/.test(doctor()), 'an unreadable config is told, not a crash');
    var u = install('claude');
    fs.chmodSync(path.join(app, '.mcp.json'), 0o600);
    test(u.status !== 0 && read('.mcp.json') === entry(server), 'install.sh leaves an unreadable config alone');
    fs.mkdirSync(path.join(app, '.claude'), { recursive: true });
    fs.chmodSync(path.join(app, '.claude'), 0o555);
    u = install('--skill', 'claude');
    fs.chmodSync(path.join(app, '.claude'), 0o755);
    test(u.status !== 0 && ! /OK . wrote .*SKILL\.md/.test(u.stdout), 'a skill that could not be written is not called OK: ' + u.stdout + u.stderr);
  }
})();

section('CLI - context names, the limit of refs, a folder with no git');
(function() {
  var run = function(root, args) {
    var r = cp.spawnSync(process.execPath, [ CLI, '--root', root ].concat(args), { encoding: 'utf8', env: Object.assign({}, process.env, { FOAM_LSP_CACHE_DIR: path.join(root, '.cache') }) });
    var out = null;
    try { out = JSON.parse(r.stdout); } catch ( e ) { /* the test prints stderr */ }
    return { status: r.status, out: out, err: r.stderr };
  };
  var fill = function(root) {
    write(root, 'src/foam.js', '');
    write(root, 'src/a/Base.js', BASE[0]);
    write(root, 'src/a/Child.js', BASE[1]);
    write(root, 'src/a/services.jrl', 'p({ "class": "foam.core.boot.CSpec", "name": "catDAO" })\np({ "class": "foam.core.boot.CSpec", "name": "bigCatDAO" })\n// p({ "class": "foam.core.boot.CSpec", "name": "offDAO" })\np({ class: "foam.core.boot.CSpec", name: \'oneQuote\' })\n');
    write(root, 'src/a/View.js', "foam.CLASS({\n  package: 'a',\n  name: 'View',\n  imports: [ 'catDAO' ],\n  // catDAO in a comment\n  methods: [\n    function go() { return this.catDAO; },\n    function on() { return this.catDAO$; }\n  ]\n});\n");
    write(root, 'src/b/Reader.java', 'class Reader { Object o = x.get("catDAO"); }\n');
    write(root, 'src/b/Lone.java', 'class Lone { Object looseWord; }\n');
  };
  var plain = tmp();
  fill(plain);

  var r = run(plain, [ 'def', 'a.Base' ]);
  test(r.status === 0 && r.out[0].path === 'src/a/Base.js', 'def answers in a folder that is no git checkout: ' + r.err);
  r = run(plain, [ 'hierarchy', 'a.Child' ]);
  test(r.status === 0 && r.out.supertypes[0] === 'a.Base', '... hierarchy too: ' + r.err);
  r = run(plain, [ 'changes' ]);
  test(r.status === 3 && r.out === null && /name the paths/.test(r.err), '... changes asks for the paths, since nothing says what changed: ' + r.err);
  r = run(plain, [ 'changes', 'src/a/Base.js' ]);
  test(r.status === 0 && r.out[0].models[0].id === 'a.Base', '... and answers for a path: ' + r.err);
  r = run(plain, [ 'status' ]);
  test(r.status === 0 && r.out.cacheHits === r.out.files && r.out.files > 0, '... the facts are kept between calls: ' + r.err);
  r = run(plain, [ 'status', '--prune' ]);
  test(r.status === 0 && r.out.dropped === 0 && r.out.kept > 0, '... and a prune keeps them: ' + r.err);
  fs.appendFileSync(path.join(plain, 'src/a/Base.js'), "foam.CLASS({ package: 'a', name: 'Late' });\n");
  r = run(plain, [ 'def', 'a.Late' ]);
  test(r.status === 0 && r.out[0].line === 9, '... an edit is seen at the next call: ' + r.err);

  // No git at all, as in a small Docker image, and one that answers in the user's language unless asked for C.
  var alone = function(git, args) {
    var dir = tmp();
    if ( git ) { write(dir, 'git', git); fs.chmodSync(path.join(dir, 'git'), 0o755); }
    return cp.spawnSync(process.execPath, [ CLI, '--root', plain ].concat(args), { encoding: 'utf8', env: Object.assign({}, process.env, { LANG: 'fr_FR.UTF-8', LC_ALL: 'fr_FR.UTF-8', PATH: dir, FOAM_LSP_CACHE_DIR: path.join(plain, '.cache') }) });
  };
  r = alone(null, [ 'def', 'a.Base' ]);
  test(r.status === 0 && /src\/a\/Base\.js/.test(r.stdout), '... with no git installed too: ' + r.stderr);
  r = alone('#!/bin/sh\nif [ "$LC_ALL" = C ]; then echo "fatal: not a git repository" >&2; else echo "fatal: pas un depot git" >&2; fi\nexit 128\n', [ 'def', 'a.Base' ]);
  test(r.status === 0 && /src\/a\/Base\.js/.test(r.stdout), '... and with a git that speaks another language: ' + r.stderr);
  fs.symlinkSync(path.join(plain, 'src/b'), path.join(plain, 'src/linked.js'));
  fs.symlinkSync('itself.js', path.join(plain, 'src/itself.js'));
  r = run(plain, [ 'def', 'a.Base' ]);
  test(r.status === 0, '... and beside a link to a folder that is named like a file: ' + r.err);

  // root reads any file
  if ( process.getuid && process.getuid() !== 0 ) {
    write(plain, 'src/shut/In.js', '');
    write(plain, 'src/a/Shut.js', '');
    fs.chmodSync(path.join(plain, 'src/shut'), 0); fs.chmodSync(path.join(plain, 'src/a/Shut.js'), 0);
    r = run(plain, [ 'def', 'a.Base' ]);
    test(r.status === 0 && /src\/shut/.test(r.err) && /Shut\.js/.test(r.err), '... and says which folder and file it cannot read: ' + r.err);
    fs.chmodSync(path.join(plain, 'src/shut'), 0o700); fs.chmodSync(path.join(plain, 'src/a/Shut.js'), 0o600);
  }
  // Unpacked inside a checkout that ignores it: git answers, for the outer one.
  var outer = tmp(), inner = path.join(outer, 'unpacked');
  cp.execFileSync('git', [ '-C', outer, 'init', '-q' ]);
  write(outer, '.gitignore', 'unpacked/\n');
  fill(inner);
  r = run(inner, [ 'def', 'a.Base' ]);
  test(r.status === 0, '... and in a folder that the checkout around it ignores: ' + r.err);
  test(run(inner, [ 'changes' ]).status === 3, '... where changes asks for the paths too');
  // A git project beside a foam3 its checkout ignores, with all of its own files staged as deleted.
  var half = tmp(), hg = function(args) { cp.execFileSync('git', [ '-C', half, '-c', 'user.name=t', '-c', 'user.email=t@t' ].concat(args)); };
  hg([ 'init', '-q' ]);
  write(half, '.gitignore', 'foam3/\n.cache/\n');
  write(half, 'src/z/Late.js', "foam.CLASS({ package: 'z', name: 'Late' });\n");
  fill(path.join(half, 'foam3'));
  hg([ 'add', '.' ]); hg([ 'commit', '-qm', 'one' ]); hg([ 'rm', '-qr', 'src' ]);
  r = run(half, [ 'changes' ]);
  test(r.status === 0 && r.out.length === 1 && r.out[0].path === 'src/z/Late.js' && r.out[0].deleted, '... and not where every file is staged as deleted: ' + JSON.stringify(r.out) + r.err);
  test(/foam3: what changed there is not listed/.test(r.err), '... which says that foam3 was not compared: ' + r.err);

  // The server's text store and type inference take texts out of git: neither hashes such a folder.
  r = cp.spawnSync(process.execPath, [ '-e', "var m = require('./lib/manifest'), r = { project: process.argv[1], foam3: process.argv[1] };" +
    "require('./lib/textStore').open(r).then(function(s) { return m.manifest(r).then(function() { return 'walked'; }, function() { return s; }); }).then(function(s) { console.log(String(s)); });", plain ],
    { encoding: 'utf8', cwd: path.join(__dirname, '..'), env: Object.assign({}, process.env, { FOAM_LSP_CACHE_DIR: path.join(plain, '.cache') }) });
  test(r.stdout.trim() === 'null' && ! r.stderr, '... with no text store, no walk and no word of it: ' + r.stdout + r.stderr);

  var app = tmp();
  fill(path.join(app, 'foam3'));
  write(app, 'src/z/Late.js', "foam.CLASS({ package: 'z', name: 'Late', extends: 'a.Base' });\n");
  r = run(app, [ '--limit', '1', 'refs', 'a.Base' ]);
  test(r.out && r.out.references[0].path === 'src/z/Late.js' && r.out.more.references.all > 1, "a cut keeps the project's own places before foam3's: " + JSON.stringify(r.out) + r.err);

  r = run(plain, [ 'refs', 'catDAO' ]);
  var hows = r.out && r.out.references.map(function(x) { return x.path + ':' + x.line + ' ' + x.how; }).join(', ');
  test(r.status === 0 && r.out.declared.path === 'src/a/services.jrl' && r.out.declared.line === 1, 'refs of a DAO name gives its services.jrl row: ' + r.err);
  test(hows === 'src/a/View.js:4 import, src/a/View.js:7 name, src/a/View.js:8 name, src/a/services.jrl:1 service, src/b/Reader.java:1 string', '... and each place, its slot too, not the comment nor bigCatDAO: ' + hows);
  r = run(plain, [ 'refs', 'oneQuote' ]);
  test(r.status === 0 && r.out.declared.line === 4, '... a row with single quotes is one too: ' + r.err);
  test(run(plain, [ 'refs', 'offDAO' ]).status === 1, '... and a row in a comment is none');

  // An app keeps services in journals beside src/, and a deployment has its own.
  write(app, 'journals/services.jrl', 'p({ "class": "foam.core.boot.CSpec", "name": "rootDAO" })\n');
  write(app, 'journals/menus.jrl', 'p({ "class": "foam.core.menu.Menu", "handler": { "daoKey": "rootDAO" } })\n');
  write(app, 'deployment/one/services.jrl', 'p({ "class": "foam.core.boot.CSpec", "name": "oneDAO" })\n');
  write(app, 'deployment/one/users.jrl', 'p({ "note": "rootDAO" })\n');
  write(app, 'foam3/journals/services.jrl', 'p({ "class": "foam.core.boot.CSpec", "name": "foamDAO" })\n');
  write(app, 'src/z/Asks.java', 'class Asks { Object a = x.get("rootDAO"), b = x.get("oneDAO"), c = x.get("foamDAO"); }\n');
  var placesOf = function(name) {
    r = run(app, [ 'refs', name ]);
    return ( r.out && r.out.declared && r.out.declared.path ) + ' < ' + ( r.out ? r.out.references.map(function(x) { return x.path; }).join() : '' ) + r.err;
  };
  test(placesOf('rootDAO') === 'journals/services.jrl < journals/menus.jrl,journals/services.jrl,src/z/Asks.java', "refs of a service that the app's root journals declare: " + placesOf('rootDAO'));
  test(placesOf('oneDAO') === 'deployment/one/services.jrl < deployment/one/services.jrl,src/z/Asks.java', '... or one deployment: ' + placesOf('oneDAO'));
  test(placesOf('foamDAO') === 'foam3/journals/services.jrl < foam3/journals/services.jrl,src/z/Asks.java', "... or foam3's root journals: " + placesOf('foamDAO'));
  write(app, 'deployment/a/services.jrl', 'p({ "class": "foam.core.boot.CSpec", "name": "rootDAO" })\n');
  test(placesOf('rootDAO').startsWith('journals/services.jrl <') && r.out.alsoDeclared[0].path === 'deployment/a/services.jrl', "a deployment's row does not take the place of the app's own: " + placesOf('rootDAO'));
  fs.rmSync(path.join(app, 'deployment/a'), { recursive: true });
  r = run(app, [ '--limit', '1', 'refs', 'foamDAO' ]);
  test(r.out.references[0].path === 'src/z/Asks.java', "... and foam3's journals come after the project's own places");
  r = run(app, [ '--limit', '1', 'refs', 'rootDAO' ]);
  test(r.out.references[0].path === 'journals/menus.jrl', '... among which are its journals');
  write(app, 'journals/flows.jrl', '// ' + 'x'.repeat(2100000) + '\np({ "daoKey": "oneDAO" })\n');
  test(placesOf('oneDAO').includes('journals/flows.jrl'), 'a root journal over 2 MB is read');
  fs.rmSync(path.join(app, 'journals/flows.jrl'));
  write(app, 'shared.jrl', 'p({ "daoKey": "oneDAO" })\n');
  fs.symlinkSync('../shared.jrl', path.join(app, 'journals/linked.jrl'));
  fs.symlinkSync('nowhere.jrl', path.join(app, 'journals/broken.jrl'));
  test(placesOf('oneDAO') === 'deployment/one/services.jrl < deployment/one/services.jrl,journals/linked.jrl,src/z/Asks.java', '... and a linked one, while a link to nothing is passed over: ' + placesOf('oneDAO'));
  fs.rmSync(path.join(app, 'journals/linked.jrl')); fs.rmSync(path.join(app, 'journals/broken.jrl'));
  fs.renameSync(path.join(app, 'deployment/one'), path.join(app, 'one'));
  r = run(app, [ 'refs', 'oneDAO' ]);
  test(r.status === 1 && /not searched.*deployment is empty/.test(r.err), 'an empty deployment folder is named: ' + r.err);
  fs.renameSync(path.join(app, 'one'), path.join(app, 'deployment/one'));
  r = run(path.join(app, 'foam3'), [ 'refs', 'foamDAO' ]);
  test(r.status === 0 && r.out.references.length === 1, 'a project that is its own foam3 is read once');

  if ( process.getuid && process.getuid() !== 0 ) {
    fs.chmodSync(path.join(app, 'journals/menus.jrl'), 0);
    r = run(app, [ 'refs', 'rootDAO' ]);
    test(r.status === 0 && r.out.references.length === 2 && /not searched.*menus\.jrl/.test(r.err), '... and names a journal it cannot read: ' + r.err);
    fs.chmodSync(path.join(app, 'journals/menus.jrl'), 0o600);
  }

  r = run(plain, [ 'refs', 'looseWord' ]);
  test(r.status === 1 && r.out.references.length === 0, 'a word no service declares and no model imports is no context name');
  r = run(plain, [ 'refs', 'noSuchDAO' ]);
  test(r.status === 1, 'refs of an unknown name still exits 1');

  r = run(plain, [ '--limit', '1', 'refs', 'catDAO' ]);
  test(r.out.references.length === 1 && r.out.more.references.all === 5 && r.out.more.references.shown === 1 && r.out.more.references.most[0] === 'src/a 4',
    '--limit cuts refs and says how many there are and where: ' + JSON.stringify(r.out.more));
  var many = '';
  for ( var i = 0 ; i < 205 ; i++ ) many += 'a.Base;\n';
  write(plain, 'src/c/Many.js', many);
  r = run(plain, [ 'refs', 'a.Base' ]);
  var all = run(plain, [ '--limit', '0', 'refs', 'a.Base' ]);
  test(run(plain, [ '--limit', '-5', 'refs', 'a.Base' ]).out.references.length === 200, 'a --limit that is no count is left out');
  test(r.out.references.length === 200 && r.out.more.references.all === all.out.references.length && all.out.references.length > 205 && ! all.out.more,
    'refs stops at 200 by itself, and --limit 0 gives all: ' + r.out.references.length + ' of ' + all.out.references.length);
})();

// For the groups that load next; `done` takes it out again while it runs.
if ( foamWas !== undefined ) process.env.FOAM3_ROOT = foamWas;

// In the queue right after `done`, so that the next group finds FOAM3_ROOT as it was.
module.exports = { done: h.withCacheDir(function() {
  return Promise.all([ took, mixed ]).catch(function(e) { test(false, 'cli tests threw - ' + ( e && e.stack ? e.stack : e )); }).finally(function() {
    if ( foamWas !== undefined ) process.env.FOAM3_ROOT = foamWas;
  });
}) };

