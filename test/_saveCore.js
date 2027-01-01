/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Saves of FOAM's own core files, run by foamIndex in a process of its own: the classes
// they replace are those every other group uses. Each check goes to file 3 as one line.

var h = require('./_harness');
var index = h.index, path = h.path, fs = h.fs;
var test = function(ok, message) { fs.writeSync(3, JSON.stringify([ !! ok, message ]) + '\n'); };

(function() {
  var tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(require('os').tmpdir(), 'foam-lsp-core-')));
  process.on('exit', function() { fs.rmSync(tmpDir, { recursive: true, force: true }); });
  // What a didSave does with the file's text.
  var save = function(n, text) {
    var file = path.join(tmpDir, n + '.js');
    fs.writeFileSync(file, text);
    index.reindexPath(file, 'class');
    index.reregisterModels(index.runModels_(text), file);
  };
  var model = function(name, extra) { return "foam.CLASS({ package: 'lsp.rebuild', name: '" + name + "', " + extra + " });\n"; };

  // The classes foam.boot makes, and one of foam.lang that foam.CLASS does.
  var boot = [ 'FObject', 'Model', 'Property', 'Simple', 'AbstractMethod', 'Method', 'Boolean', 'AxiomArray' ];
  test(boot.every(function(n) { return index.isBootClass_('foam.lang.' + n); }) && ! index.isBootClass_('foam.lang.String') && ! index.isBootClass_('foam.u2.View'),
    'the classes foam.boot makes are told from the others: ' + boot.filter(function(n) { return ! index.isBootClass_('foam.lang.' + n); }));
  var was = boot.map(function(n) { return foam.lang[n]; });
  var told = [], logged = console.error;
  console.error = function(text) { told.push(String(text)); };
  boot.forEach(function(n) {
    var p = path.join(h.roots.foam3, 'src/foam/lang', n + '.js');
    if ( fs.existsSync(p) ) index.reregisterModels(index.runModels_(fs.readFileSync(p, 'utf8')), p);
  });
  console.error = logged;
  test(told.some(function(t) { return /foam\.lang\.Property: .* after a restart/.test(t); }), 'a save of one says that it needs a restart (got ' + told.length + ' lines)');
  test(boot.every(function(n, i) { return foam.lookup('foam.lang.' + n) === was[i] && foam.lang[n] === was[i]; }), 'a save of their files leaves them as they are');
  save('AfterBoot', model('AfterBoot', "properties: [ { class: 'String', name: 'x', value: 'v' } ], methods: [ function m() { return this.x; } ]"));
  test(foam.lookup('lsp.rebuild.AfterBoot').create().m() === 'v', 'and a class saved after it still works');

  // FOAM needs foam.lang.Import to build any class, that one too.
  var saveLang = function(n, edit) {
    var p = path.join(h.roots.foam3, 'src/foam/lang', n + '.js'), text = fs.readFileSync(p, 'utf8');
    index.reregisterModels(index.runModels_(edit ? edit(text) : text), p);
  };
  var imp = foam.lang.Import, currency = foam.lookup('foam.lang.Currency');
  saveLang('ImportsExports');
  test(foam.lang.Import === imp && foam.lookup('foam.lang.Import') === imp && foam.lookup('Import') === imp, 'a class the LSP runs on that does not build again stays as it was');
  saveLang('Currency', function(t) { return t.replace("extends: 'foam.lang.Unit'", "extends: 'lsp.rebuild.Typo'"); });
  test(foam.lookup('foam.lang.Currency') === currency && foam.lang.Currency === currency && !! foam.USED['foam.lang.Currency'], 'so does one saved with a typo');
  saveLang('Currency', function(t) { return t.replace('constants: {', 'constants: { LSP_NEW: 1,'); });
  test(foam.lookup('foam.lang.Currency').getAxiomByName('LSP_NEW') && foam.lang.Currency === foam.lookup('foam.lang.Currency') && foam.lookup('foam.lang.Currency') !== currency,
    'and once it builds the new one answers');
  saveLang('Currency');

  // FOAM registered String before it made the context the LSP looks in, which only inherits it.
  var string = foam.lang.String, listening = function() {
    for ( var n = 0, at = foam.lang.Property.pubsub_.private_.listeners.children.installAxiom.next ; at ; at = at.next ) n++;
    return n;
  };
  var many = function() { return foam.lang.String.getAxiomsByClass(foam.lang.Property).map(function(a) { return a.name; }).sort().join(); };
  var before = listening(), all = many();
  saveLang('types', function(t) { return t.replace("name: 'String',", "name: 'String', implements: [ 'lsp.rebuild.Typo' ],"); });
  test(foam.lang.String === string && listening() === before, 'String saved with a typo stays, and still hears of its parent (' + before + ', got ' + listening() + ')');
  saveLang('types');
  test(foam.lang.String !== string && many() === all, 'saved whole it is a new class, with the refinements of other files');
  test(listening() === before, 'and the parent forgets the class it replaced (' + before + ', got ' + listening() + ')');
  save('AfterImport', model('AfterImport', "imports: [ 'user?' ], properties: [ { class: 'String', name: 'x', value: 'v' } ]"));
  test(foam.lookup('lsp.rebuild.AfterImport').create().x === 'v', 'a class with imports saved after them still works');

  // A refinement with an id that a file of foam3 declares too, saved and then renamed.
  index.buildFileIndex();
  var copy = function(id, name) {
    return "foam.CLASS({ package: 'foam.lang', name: '" + name + "', refines: 'foam.lang." + id + "', properties: [ 'lspMine' ] });\n";
  };
  save('Copy', copy('String', 'StringPropertyValidationRefinement'));
  save('Copy', copy('Date', 'StringPropertyValidationRefinement'));
  save('Copy', copy('String', 'LspRenamed'));
  saveLang('types');
  test(!! foam.lang.String.getAxiomByName('minLength') && !! foam.lang.String.getAxiomByName('lspMine'), 'a copied refinement, renamed: the one it was copied from still counts');
  save('Copy', copy('Currency', 'Currency'));
  save('Copy', '');
  saveLang('Currency', function(t) { return t.replace('constants: {', 'constants: { LSP_LAST: 1,'); });
  test(!! foam.lookup('foam.lang.Currency').getAxiomByName('LSP_LAST'), 'a refinement named after its class, taken out of another file: a save of the class still shows');

  // A class outside foam.lang that a parent context holds too.
  var element = index.latestModel_('foam.u2.Element').source, text = fs.readFileSync(element, 'utf8');
  var saveElement = function(t) { index.reregisterModels(index.runModels_(t), element); };
  saveElement(text.replace("name: 'Element',", "name: 'Elemen',"));
  saveElement(text);
  test(!! foam.lookup('foam.u2.Element'), 'a name half typed, then typed back: the class is there');
  saveElement(text.replace(/(name: 'Element',[^]*?properties: \[)/, "$1 'lspNew',"));
  test(!! foam.lookup('foam.u2.Element').getAxiomByName('lspNew'), 'and its next save shows');

  // Typed before its package.
  [ 'String', 'Property', 'Color' ].forEach(function(n) {
    save('Unpackaged', "foam.CLASS({ name: '" + n + "', properties: [ 'a' ] });\n");
    save('After' + n, model('After' + n, "properties: [ { class: '" + n + "', name: 'x' } ]"));
    test(foam.lookup('lsp.rebuild.After' + n).getAxiomByName('x').cls_.id === 'foam.lang.' + n, 'a class with no package yet named ' + n + ' leaves the property type');
  });

  // A child above its parent in the file (PromiseSlot, then SimpleSlot).
  saveLang('Slot', function(t) { return t.replace(/(name: 'SimpleSlot',[^]*?methods: \[)/, "$1 function lspSaved() {},"); });
  test(!! foam.lang.SimpleSlot.getAxiomByName('lspSaved') && !! foam.lang.PromiseSlot.getAxiomByName('lspSaved'), 'a child declared above its parent has what one save adds to the parent');
  saveLang('Slot');
  test(! foam.lang.PromiseSlot.getAxiomByName('lspSaved'), 'and loses it with the next save');

  // Every file of a class the LSP runs on, saved as it is: no class loses an axiom, and each axiom is an instance
  // of the class its type names now. Import and FObjectArray do not build again (see replaceRunning_).
  var keeps = index.lspRuns_(), cache = foam.__context__.__cache__;
  var built = Object.keys(cache).filter(function(id) { return ! foam.Function.isInstance(cache[id]); });
  var held = function() {
    var out = new Map();
    built.forEach(function(id) {
      var map = ( foam.maybeLookup(id) || {} ).axiomMap_;
      for ( var name in map ) {
        var type = map[name].cls_ && map[name].cls_.id, cls = type && foam.maybeLookup(type);
        out.set(id + '.' + name, type + ( cls && cls.isInstance && ! cls.isInstance(map[name]) ? ', no instance of it' : '' ));
      }
    });
    return out;
  };
  // What the refinements removed above left on them goes with a save.
  saveLang('types');
  saveLang('Currency');
  var sources = new Set(index.getAllClassIds().filter(function(id) { return keeps(id) && ! index.isBootClass_(id) && id.indexOf('foam.parse.lsp.') !== 0; })
    .map(function(id) { return index.getFilePath(id); }).filter(Boolean));
  var was = held(), differ = [];
  console.error = function() {};
  sources.forEach(function(p) { index.reregisterModels(index.runModels_(fs.readFileSync(p, 'utf8')), p); });
  console.error = logged;
  var now = held();
  was.forEach(function(type, key) { if ( now.get(key) !== type ) differ.push(key + ': ' + type + ' / ' + now.get(key)); });
  test(sources.size > 50 && was.size > 100000 && ! differ.length, 'core files saved as they are change no axiom (' + sources.size + ' files, ' + was.size + ' axioms, ' + differ.length + ' differ: ' + differ.slice(0, 4).join(' | ') + ')');
  // The harness holds the process open.
  process.exit(0);
})();
