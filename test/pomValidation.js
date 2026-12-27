/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// POM membership diagnostics + pull-diagnostic shape.

var h = require('./_harness');
var test = h.test, section = h.section;
var index = h.index, diagHandler = h.diagHandler;


// === PomValidator — orphans / missing / duplicates ===

section('PomValidator');

index.buildFileIndex();

var validator = foam.parse.lsp.handlers.PomValidator.create({ index: index });
var path_      = require('path');
var foam3Root_ = h.roots.foam3;
var result    = validator.validate();

test(result && typeof result === 'object', 'PomValidator.validate returns an object');
test(Array.isArray(result.orphans),    'result.orphans is an array');
test(Array.isArray(result.missing),    'result.missing is an array');
test(Array.isArray(result.duplicates), 'result.duplicates is an array');

// Missing should be exactly zero on a healthy checkout — every POM entry
// should resolve to a real file.
test(result.missing.length === 0,
  'No POM entries point at missing files (count=' + result.missing.length + ')');


// A file that declares only a foam.LIB gets no class id, so the index alone
// never sees it; the loaded pom that lists it is what puts it in the build.
(function() {
  var fs = require('fs'), os = require('os'), path = require('path');
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pom-lib-'));
  var src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, 'x'), { recursive: true });
  fs.writeFileSync(path.join(src, 'x/Cls.js'),      "foam.CLASS({ package: 'x', name: 'Cls' });\n");
  fs.writeFileSync(path.join(src, 'x/lib.js'),      "foam.LIB({ name: 'x.lib' });\n");
  fs.writeFileSync(path.join(src, 'x/Unlisted.js'), "foam.LIB({ name: 'x.unlisted' });\n");
  var stub = { fileIndex_: { 'x.Cls': path.join(src, 'x/Cls.js') } };
  foam.poms.push({ location: src, files: [ { name: 'x/Cls' }, { name: 'x/lib' } ] });
  try {
    var r = foam.parse.lsp.handlers.PomValidator.create({ index: stub }).validate();
    test(r.orphans.indexOf(path.join(src, 'x/lib.js')) === -1,
      'a LIB-only file listed in a loaded pom is not an orphan');
    test(r.orphans.indexOf(path.join(src, 'x/Unlisted.js')) !== -1,
      'a LIB-only file in no pom is still an orphan');
  } finally {
    foam.poms.pop();
  }
})();

test(result.orphans.indexOf(path_.join(foam3Root_, 'src/foam/lang/Boot.js')) === -1,
  'foam/lang/Boot.js (listed in src/pom.js) is not reported as in no pom');


test(require('../lib/read/outline').pom("foam.POM({ files: [ { name: 'Halfway").files[0].name === undefined,
  'a pom name still being typed is not reported without its last character');

// === Pull diagnostics — DiagnosticsHandler shape suitable for textDocument/diagnostic ===

section('Pull-diagnostic shape');

// The dispatch in server.js for textDocument/diagnostic wraps existing
// DiagnosticsHandler output. Smoke-test the handler shape so the wire
// format stays valid.
var unknownText = "foam.CLASS({\n  extends: 'foo.bar.Nonexistent'\n});";
var diags = diagHandler.handle(unknownText, 'file:///t');
test(Array.isArray(diags), 'DiagnosticsHandler.handle returns an array (ready for pull-diagnostic wrap)');
test(diags.every(function(d) { return d.range && typeof d.message === 'string'; }),
  'each diagnostic has range + message');

// A class file saved after boot is indexed under its nearest pom.js before any
// pom lists it; the index row alone must not make it count as listed (#13).
(function() {
  var fs = require('fs'), os = require('os'), path = require('path');
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pom-saved-'));
  var src = path.join(dir, 'src');
  fs.mkdirSync(path.join(src, 'x'), { recursive: true });
  var pomPath = path.join(src, 'pom.js');
  fs.writeFileSync(pomPath, "foam.POM({ name: 'p', files: [ { name: 'x/Listed' } ] });\n");
  var listed   = path.join(src, 'x/Listed.js');
  var unlisted = path.join(src, 'x/Saved.js');
  fs.writeFileSync(listed,   "foam.CLASS({ package: 'x', name: 'Listed' });\n");
  fs.writeFileSync(unlisted, "foam.CLASS({ package: 'x', name: 'Saved' });\n");
  var idx = foam.parse.lsp.FoamIndex.create();
  idx.fileIndex_ = {};
  idx.indexFileClasses_(listed, ['js'], pomPath, 'x/Listed', fs);
  idx.reindexPath(unlisted, 'class');
  try {
    var r = foam.parse.lsp.handlers.PomValidator.create({ index: idx }).validate();
    test(r.orphans.indexOf(unlisted) !== -1,
      'a class file saved after boot that no pom lists is still an orphan');
    test(r.orphans.indexOf(listed) === -1,
      'a class file its pom lists is not an orphan');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

// validateAsync is validate() with yields in the walk, so a lint on the
// JSON-RPC thread lets queued requests run: same result, and a callback
// queued before it finishes fires before it does.
module.exports.done = (async function() {
  var interleaved = 0;
  var pending = validator.validateAsync();
  setImmediate(function() { interleaved++; });
  var asyncResult = await pending;
  test(JSON.stringify(asyncResult) === JSON.stringify(result),
    'validateAsync returns the same result as validate');
  test(interleaved === 1, 'validateAsync yields to the event loop before it resolves');
})();
