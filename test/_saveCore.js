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
  var ends = function() { return index.relationshipsOn_('foam.lang.Currency').map(function(e) { return e.relationship.name; }).sort().join(); }, had = ends();
  saveLang('Currency');
  test(had && ends() === had, 'a save keeps the relationships of the class (' + had + ', got ' + ends() + ')');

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

  // FOAM can not define a constant twice on a class.
  var fixed = function(extra, value) {
    return "foam.CLASS({ package: 'lsp.rebuild', name: 'Fixed', refines: 'foam.lang.Currency', constants: { LSP_FIXED: " + value + " }, messages: [ { name: 'LSP_SAID', message: 'a' } ], properties: [ " + extra + " ], methods: [ function lspAfter" + value + "() {} ] });\n";
  };
  save('Fixed', fixed("'lspOne'", 1));
  save('Fixed', fixed("'lspOne', 'lspTwo'", 2));
  test(!! foam.lang.Currency.getAxiomByName('lspTwo') && !! foam.lang.Currency.getAxiomByName('lspAfter2') && foam.lang.Currency.LSP_FIXED === 1 && index.refused_().indexOf('foam.lang.Currency') === -1,
    'a refinement with a constant and a message saved again brings what it adds');
  var said = [];
  console.error = function(t) { said.push(String(t)); };
  save('Fixed', fixed("'lspOne', 'lspTwo'", 3));
  var edits = said.join('\n');
  var clash = "foam.CLASS({ package: 'lsp.rebuild', name: 'Clash', refines: 'foam.lang.Currency', constants: { LSP_FIXED: 9 }, methods: [ function lspClash() {} ] });\n";
  save('Clash', clash);
  said.length = 0;
  save('Clash', clash);
  var held = index.holdsFile(path.join(tmpDir, 'Clash.js'));
  save('Clash', '');
  said.push('|');
  save('Fixed', '');
  save('Moved', fixed("'lspOne', 'lspTwo', 'lspThree'", 4));
  saveLang('Validation');
  console.error = logged;
  test(/Fixed: .*LSP_FIXED.* after a restart/.test(edits), 'an edit of its constant says that it needs a restart (got ' + edits + ')');
  test(/Clash: Cannot redefine property: LSP_FIXED/.test(said.join('\n')) && ! held, 'a constant that another refinement gave the class is refused, at a second save too');
  test(!! foam.lang.Currency.getAxiomByName('lspThree') && ! /redefine/.test(said.join('\n').split('|')[1]), 'a refinement that moved to another file, and one with a constant from a mixin, are not (got ' + said.join(' ').split('|')[1] + ')');
  save('Moved', '');
  save('Fixed', '');

  var langClass = function(name, extra) { return "foam.CLASS({ package: 'foam.lang', name: '" + name + "', " + extra + " });\n"; };
  save('Above', langClass('LspUser', "implements: [ 'foam.lang.LspFace' ], properties: [ { class: 'foam.lang.LspType', name: 'x' } ]") +
    "foam.INTERFACE({ package: 'foam.lang', name: 'LspFace', properties: [ 'one' ] });\n" + langClass('LspType', "extends: 'foam.lang.String', properties: [ [ 'value', 'one' ] ]"));
  var user = foam.maybeLookup('foam.lang.LspUser');
  test(!! user && !! user.getAxiomByName('one') && user.create().x === 'one', 'a class declared above its interface and above the type of its property is built');

  // A property that names its class merges with its parent's while the two are of one class.
  saveLang('types');
  saveLang('types');
  save('Over', model('Over', "properties: [ { class: 'String', name: 's', label: 'L', value: 'dflt' } ]") +
    model('OverChild', "extends: 'lsp.rebuild.Over', properties: [ { class: 'String', name: 's', help: 'h' } ]"));
  foam.lookup('lsp.rebuild.Over');
  saveLang('types');
  saveLang('types');
  save('OverLater', model('OverLater', "extends: 'lsp.rebuild.Over', properties: [ { class: 'String', name: 's', help: 'h' } ]"));
  test([ 'OverChild', 'OverLater' ].every(function(n) { var s = foam.lookup('lsp.rebuild.' + n).getAxiomByName('s'); return s.label === 'L' && s.value === 'dflt' && s.help === 'h'; }),
    'an override keeps what it inherits after two saves of its type');

  // The parent of a type of axiom has no axioms of its own.
  var axP = function(extra) { save('AxP', model('AxP', ( extra || '' ) + "properties: [ 'name' ], methods: [ function installInClass() {} ]")); };
  axP();
  save('AxB', model('AxB', "extends: 'lsp.rebuild.AxP'"));
  save('AxHolder', model('AxHolder', "axioms: [ { class: 'lsp.rebuild.AxB', name: 'ax1' } ]"));
  foam.lookup('lsp.rebuild.AxHolder');
  var isAx = function() {
    var held = foam.lookup('lsp.rebuild.AxHolder').getAxiomByName('ax1');
    return [ 'AxP', 'AxB' ].every(function(n) { return foam.lookup('lsp.rebuild.' + n).isInstance(held); }) && foam.lookup('lsp.rebuild.AxP').isInstance(foam.lookup('lsp.rebuild.AxB').create());
  };
  axP();
  axP();
  test(isAx(), 'an axiom is an instance of its type\'s parent, saved twice');
  console.error = function() {};
  axP("implements: [ 'lsp.rebuild.Typo' ], ");
  axP("implements: [ 'lsp.rebuild.Typo' ], ");
  console.error = logged;
  axP();
  test(isAx(), 'and after saves with a typo, then without');
  console.error = function() {};
  var ownType = function(extra) { save('AxB', model('AxB', ( extra || '' ) + "extends: 'lsp.rebuild.AxP'")); };
  ownType("mixins: [ 'lsp.rebuild.Typo' ], ");
  console.error = logged;
  ownType();
  test(isAx(), 'so is one whose own type had the typo');

  // Two refinements of one id in one file, which is then broken on disk with no save.
  var two = function(name) { return "foam.CLASS({ package: 'lsp.rebuild', name: 'TwoRefine', refines: 'lsp.rebuild.Two', properties: [ '" + name + "' ] });\n"; };
  // A file under no pom has no row in the index.
  fs.writeFileSync(path.join(tmpDir, 'pom.js'), 'foam.POM({ files: [] });\n');
  save('Two', model('Two', "properties: [ 'a' ]"));
  save('TwoRefine', two('b') + two('c'));
  save('Two', model('Two', "properties: [ 'a' ]"));
  var has = function() { var cls = foam.lookup('lsp.rebuild.Two'); return [ 'a', 'b', 'c' ].filter(function(n) { return cls.getAxiomByName(n); }).join(''); };
  test(has() === 'abc', 'two refinements of one id in a file are both there after a save of their class (got ' + has() + ')');
  fs.writeFileSync(path.join(tmpDir, 'TwoRefine.js'), '<<<<');
  console.error = function() {};
  save('Two', model('Two', "properties: [ 'a' ]"));
  console.error = logged;
  test(/b|c/.test(has()), 'a file broken on disk keeps the refinement that is held (got ' + has() + ')');

  // A class and a refinement of its own name in one file.
  var same = function(n) { return model(n, "extends: 'lsp.rebuild.SameP', properties: [ 'a' ]") + "foam.CLASS({ package: 'lsp.rebuild', name: '" + n + "', refines: 'lsp.rebuild." + n + "', properties: [ 'b' ] });\n"; };
  save('SameP', model('SameP', "properties: [ 'p0' ]"));
  save('Same', same('Same'));
  var hasSame = function() { var cls = foam.maybeLookup('lsp.rebuild.Same'); return [ 'a', 'b', 'p0', 'p1', 'p2' ].filter(function(n) { return cls && cls.getAxiomByName(n); }).join(); };
  var seen = [ 'p1', 'p2' ].map(function(n) { save('SameP', model('SameP', "properties: [ '" + n + "' ]")); return hasSame(); });
  test(seen.join(' ') === 'a,b,p1 a,b,p2', 'a class refined under its own name in its file follows each save of its parent (got ' + seen.join(' ') + ')');
  save('Same', same('Other'));
  test(! foam.maybeLookup('lsp.rebuild.Same') && !! foam.maybeLookup('lsp.rebuild.Other'), 'and is gone once renamed');

  index.snapshotRegistered();
  save('Two', model('Two', "properties: [ 'a' ]"));
  save('TwoRefine', two('b') + two('c'));
  index.registeredIds_[path.join(tmpDir, 'TwoRefine.js')] = [ 'lsp.rebuild.TwoRefine' ];
  var holds = [ index.holdsFile(path.join(tmpDir, 'TwoRefine.js')) ];
  save('Two', model('Two', "properties: [ 'a' ]"));
  holds.push(index.holdsFile(path.join(tmpDir, 'TwoRefine.js')));
  test(holds.join() === 'true,true', 'a file with two refinements of one id of an ordinary class counts as registered, saved itself and after its class (got ' + holds + ')');

  var filters = path.join(h.roots.foam3, 'src/foam/u2/filter/FilterRefinements.js'), heldFile = index.holdsFile(filters);
  saveLang('types');
  index.reregisterModels(index.runModels_(fs.readFileSync(index.getFilePath('foam.lang.Reference'), 'utf8')), index.getFilePath('foam.lang.Reference'));
  test(heldFile && index.holdsFile(filters), 'a file with two refinements of one id still counts as registered after a save of a class it refines (got ' + heldFile + ')');

  // A class the LSP runs on, saved before the class it names.
  var laterCurrency = function(rest) { saveLang('Currency', function(t) { return t.replace("extends: 'foam.lang.Unit'", "extends: 'foam.lang.Unit', implements: [ 'lsp.rebuild.Later' ]").replace('constants: {', 'constants: { ' + ( rest || '' )); }); };
  var later = function(extra) { save('Later', "foam.INTERFACE({ package: 'lsp.rebuild', name: 'Later', " + extra + "properties: [ 'lspLater' ] });\n"); };
  var hasLater = function() { return !! foam.lookup('foam.lang.Currency').getAxiomByName('lspLater'); };
  console.error = function() {};
  laterCurrency();
  later("implements: [ 'lsp.rebuild.Typo' ], ");
  var early = hasLater();
  later('');
  console.error = logged;
  test(! early && hasLater() && foam.lang.Currency === foam.lookup('foam.lang.Currency'), 'a core class that names a class saved after it, with a typo first, is replaced once that one builds');
  save('Later', '');
  saveLang('Currency');
  console.error = function() {};
  laterCurrency();
  saveLang('Currency');
  later('');
  console.error = logged;
  test(! hasLater(), 'and is not when its file was saved without the name meanwhile');

  // An enum with a typo, then without: what holds a value has one of the enum as it is.
  var mode = function(extra) { save('Mode', "foam.ENUM({ package: 'lsp.rebuild', name: 'Mode', " + extra + "values: [ 'ON', 'OFF' ] });\n"); };
  mode('');
  save('Lamp', model('Lamp', "properties: [ { class: 'Enum', of: 'lsp.rebuild.Mode', name: 'mode', value: 'ON' } ]"));
  foam.lookup('lsp.rebuild.Lamp');
  console.error = function() {};
  mode("implements: [ 'lsp.rebuild.Typo' ], ");
  console.error = logged;
  mode('');
  test(foam.lookup('lsp.rebuild.Lamp').getAxiomByName('mode').value === foam.lookup('lsp.rebuild.Mode').ON, 'a property has the value of an enum that was saved with a typo, then without');

  // An inner class, by the same road.
  var outer = function(extra) { save('Outer', model('Outer', extra + "classes: [ { name: 'In', properties: [ 'a' ] } ]")); };
  outer('');
  foam.lookup('lsp.rebuild.Outer');
  console.error = function() {};
  outer("implements: [ 'lsp.rebuild.Typo' ], ");
  outer("implements: [ 'lsp.rebuild.Typo' ], ");
  console.error = logged;
  outer('');
  test(!! foam.maybeLookup('lsp.rebuild.Outer.In'), 'an inner class is known after its outer class was saved with a typo, then without');

  // A class that cannot be dropped.
  save('Stuck', model('Stuck', "properties: [ 'a' ]"));
  foam.lookup('lsp.rebuild.Stuck');
  save('Free', model('Free', "extends: 'lsp.rebuild.Stuck'"));
  var drop = index.dropClass_, told2 = [];
  index.dropClass_ = function(id) { if ( id === 'lsp.rebuild.Stuck' ) throw new Error('stuck'); return drop.apply(index, arguments); };
  console.error = function(t) { told2.push(String(t)); };
  save('Free', model('Free', "extends: 'lsp.rebuild.Stuck', properties: [ 'b' ]"));
  save('Stuck', model('Stuck', "properties: [ 'c' ]"));
  save('Free', model('Free', "extends: 'lsp.rebuild.Stuck', properties: [ 'd' ]"));
  console.error = logged;
  index.dropClass_ = drop;
  test(!! foam.lookup('lsp.rebuild.Free').getAxiomByName('d') && told2.some(function(t) { return /Stuck.*stuck/.test(t); }), 'a class that cannot be dropped is named in the log and does not stop the next');
  save('Stuck', '');
  save('Free', '');

  // A refinement of a core class that requires another, taken out of its file.
  save('Uses', "foam.CLASS({ package: 'lsp.rebuild', name: 'CurrencyUses', refines: 'foam.lang.Currency', requires: [ 'lsp.rebuild.Lamp' ] });\n");
  var uses = function() { return index.getRequirers('lsp.rebuild.Lamp').join(); };
  var used = uses();
  save('Uses', '');
  test(used === 'lsp.rebuild.CurrencyUses' && uses() === '', 'a refinement taken out of its file requires nothing more (got ' + used + ' / ' + uses() + ')');

  // While something is refused, a save of another file does not try to build it again, which is slow and logs why each time.
  var lines = function(ready) {
    console.error = function() {};
    ready();
    save('Other2', model('Other2', "properties: [ 'z' ]"));
    var count = 0;
    console.error = function() { count++; };
    for ( var i = 0 ; i < 4 ; i++ ) save('Other2', model('Other2', "properties: [ 'z" + i + "' ]"));
    console.error = logged;
    return count;
  };
  var quiet = [
    lines(function() { mode("implements: [ 'lsp.rebuild.Typo' ], "); }),
    lines(function() { mode(''); outer("implements: [ 'lsp.rebuild.Typo' ], "); }),
    lines(function() { outer(''); save('Later', ''); laterCurrency(); later("implements: [ 'lsp.rebuild.Typo' ], "); })
  ];
  test(quiet.join() === '0,0,0', 'an enum, a class with an inner class, and a core class that waits for a refused one log nothing at the saves of others (got ' + quiet + ')');
  save('Typo', "foam.INTERFACE({ package: 'lsp.rebuild', name: 'Typo', properties: [ 'lspTypo' ] });\n");
  test(hasLater() && !! foam.lang.Currency.getAxiomByName('lspTypo'), 'and the core class is replaced once the name two steps away is there');
  save('Typo', '');
  save('Later', '');
  saveLang('Currency');

  // A waiting class that moved to another file, and one with its child in the same file.
  var inLang = function(name, extra) { return "foam.CLASS({ package: 'foam.lang', name: '" + name + "', " + extra + " });\n"; };
  var props = function(id) { return foam.lookup(id).getAxiomsByClass(foam.lang.Property).map(function(a) { return a.name; }).filter(function(n) { return /^lsp/.test(n); }).sort().join(); };
  save('Here', inLang('LspMoved', "properties: [ 'lspOne' ]") + inLang('LspParent', "properties: [ 'lspOne' ]") + inLang('LspChild', "extends: 'foam.lang.LspParent', properties: [ 'lspMore' ]"));
  foam.lookup('foam.lang.LspMoved');
  foam.lookup('foam.lang.LspChild');
  console.error = function() {};
  save('Here', inLang('LspMoved', "implements: [ 'lsp.rebuild.Later' ], properties: [ 'lspOld' ]") + inLang('LspParent', "implements: [ 'lsp.rebuild.Later' ], properties: [ 'lspTwo' ]") +
    inLang('LspChild', "extends: 'foam.lang.LspParent', properties: [ 'lspMore2' ]"));
  save('There', inLang('LspMoved', "properties: [ 'lspNew' ]"));
  later('');
  console.error = logged;
  test(props('foam.lang.LspMoved') === 'lspNew', 'a core class that moved to another file while its older text waited keeps the new one (got ' + props('foam.lang.LspMoved') + ')');
  test(props('foam.lang.LspParent') === 'lspLater,lspTwo' && props('foam.lang.LspChild') === 'lspLater,lspMore2,lspTwo',
    'a child saved while its parent waits follows it (got ' + props('foam.lang.LspParent') + ' / ' + props('foam.lang.LspChild') + ')');
  save('Here', '');
  save('There', '');
  save('Later', '');

  // What is missing is a type of foam.lang, named by what a core class waits for, by an enum and by an outer class.
  mode('');
  outer('');
  foam.lookup('lsp.rebuild.Lamp');
  foam.lookup('lsp.rebuild.Outer');
  console.error = function() {};
  save('Here', inLang('LspWaits', "properties: [ 'lspOne' ]"));
  foam.lookup('foam.lang.LspWaits');
  save('Here', inLang('LspWaits', "implements: [ 'lsp.rebuild.Later' ], properties: [ 'lspTwo' ]"));
  save('Later', "foam.CLASS({ package: 'lsp.rebuild', name: 'Later', properties: [ { class: 'foam.lang.LspArrives', name: 'lspLater' } ] });\n");
  mode("properties: [ { class: 'foam.lang.LspArrives', name: 'lspOfMode' } ], ");
  outer("extends: 'foam.lang.LspArrives', ");
  save('Other2', model('Other2', "properties: [ 'y' ]"));
  save('There', inLang('LspArrives', "extends: 'foam.lang.String'"));
  console.error = logged;
  var arrived = [ props('foam.lang.LspWaits') === 'lspLater,lspTwo', foam.lookup('lsp.rebuild.Lamp').getAxiomByName('mode').value === foam.lookup('lsp.rebuild.Mode').ON, !! foam.maybeLookup('lsp.rebuild.Outer.In') ];
  test(arrived.join() === 'true,true,true', 'all three are as they should be once that type is saved (got ' + arrived + ')');
  mode('');
  outer('');
  save('Later', '');

  // What another class is refused for is in a type that is there: one of foam.lang, then an ordinary one.
  var mended = [ 'foam.lang', 'lsp.rebuild' ].map(function(pkg, i) {
    var name = 'LspMended' + i, type = function(bug) {
      return "foam.CLASS({ package: '" + pkg + "', name: '" + name + "', extends: 'foam.lang.String', methods: [ function installInClass(c) { " + bug + " } ] });\n";
    };
    console.error = function() {};
    save('There', type("throw new Error('bug');"));
    save('Here', inLang('LspNeeds' + i, "properties: [ 'lspOne' ]"));
    foam.lookup('foam.lang.LspNeeds' + i);
    save('Here', inLang('LspNeeds' + i, "implements: [ 'lsp.rebuild.Later' ], properties: [ 'lspTwo' ]"));
    save('Later', "foam.INTERFACE({ package: 'lsp.rebuild', name: 'Later', properties: [ { class: '" + pkg + '.' + name + "', name: 'lspLater' } ] });\n");
    var early = props('foam.lang.LspNeeds' + i);
    save('There', type(''));
    console.error = logged;
    var late = props('foam.lang.LspNeeds' + i);
    save('Later', '');
    return early + ' ' + late;
  });
  test(mended.join() === 'lspOne lspLater,lspTwo,lspOne lspLater,lspTwo', 'a waiting class is replaced once the bug in a type it needs is fixed (got ' + mended + ')');

  // The same for a class of axioms, which a refinement names, and a core class.
  var axiom = function(bug, name) { save('There', model(name || 'LspAxiom', "properties: [ 'name' ], methods: [ function installInClass(c) { " + bug + " } ]")); };
  save('Lamp2', model('Lamp2', "properties: [ 'a' ]"));
  save('Here', inLang('LspAxed', "properties: [ 'lspOne' ]"));
  foam.lookup('lsp.rebuild.Lamp2');
  foam.lookup('foam.lang.LspAxed');
  console.error = function() {};
  save('Here', inLang('LspAxed', "axioms: [ { class: 'lsp.rebuild.LspAxiom', name: 'x' } ], properties: [ 'lspTwo' ]"));
  axiom("throw new Error('bug');");
  axiom('');
  var axed = props('foam.lang.LspAxed');
  axiom("throw new Error('bug');");
  save('Lamp2More', "foam.CLASS({ package: 'lsp.rebuild', name: 'Lamp2More', refines: 'lsp.rebuild.Lamp2', axioms: [ { class: 'lsp.rebuild.LspAxiom', name: 'x' } ], properties: [ 'lspTwo' ] });\n");
  foam.maybeLookup('lsp.rebuild.Lamp2');
  axiom('');
  console.error = logged;
  test(props('lsp.rebuild.Lamp2') === 'lspTwo' && axed === 'lspTwo', 'so are a refinement and a core class with an axiom of a class that had a bug (got ' + props('lsp.rebuild.Lamp2') + ' / ' + axed + ')');
  // A type that no built class has an axiom of, in one list each.
  var listed = [ 'axioms', 'actions' ].map(function(list) {
    save('Lamp2More', '');
    save('Lamp2', '');
    console.error = function() {};
    axiom("throw new Error('bug');", 'Lsp_' + list);
    save('Lamp2', model('Lamp2', list + ": [ { class: 'lsp.rebuild.Lsp_" + list + "', name: 'x' } ]"));
    var early = index.build_('lsp.rebuild.Lamp2');
    axiom('', 'Lsp_' + list);
    console.error = logged;
    return ! early && !! index.build_('lsp.rebuild.Lamp2');
  });
  test(listed.join() === 'true,true', 'a class with an entry of a type that had a bug is there once that is fixed: axioms, actions (got ' + listed + ')');

  // `css:` gives an axiom that the class does not name; the type itself builds with the bug.
  var cssFile = path.join(h.roots.foam3, 'src/foam/u2/CSS.js'), cssText = fs.readFileSync(cssFile, 'utf8');
  var saveCSS = function(t) { index.reregisterModels(index.runModels_(t), cssFile); };
  console.error = function() {};
  saveCSS(cssText.replace(/function installInClass\(.*\{/, "$& throw new Error('bug');"));
  save('Styled', model('Styled', "extends: 'foam.u2.Element', css: '^ { top: 0; }'"));
  var styled = index.build_('lsp.rebuild.Styled');
  saveCSS(cssText);
  console.error = logged;
  test(! styled && !! index.build_('lsp.rebuild.Styled'), 'so is one with css once a bug in foam.u2.CSS is fixed');
  save('Styled', '');
  save('Lamp2More', '');
  save('Lamp2', '');
  save('Here', '');
  save('There', '');

  // What else gives the class the constant: a refinement with the same id in another file, one of an interface; and what does not: a method.
  var gives = function(id, target, extra) { return "foam.CLASS({ package: 'lsp.rebuild', name: '" + id + "', refines: '" + target + "', " + extra + " });\n"; };
  var refusedBy = function(id, name) {
    said.length = 0;
    console.error = function(t) { said.push(String(t)); };
    save('Mine', gives(id, 'foam.lang.LspTarget', "constants: { " + name + ": [ 1 ] }, methods: [ function lspMine1() {} ]"));
    save('Mine', gives(id, 'foam.lang.LspTarget', "constants: { " + name + ": [ 2 ] }, methods: [ function lspMine2() {} ]"));
    console.error = logged;
    var out = ! foam.lang.LspTarget.getAxiomByName('lspMine2') || /Cannot redefine/.test(said.join());
    save('Mine', '');
    return out;
  };
  // The index has the refinements of a file that a pom.js names.
  var pom = path.join(tmpDir, 'pom.js');
  fs.writeFileSync(pom, "foam.POM({ files: [ { name: 'Twin' }, { name: 'Mine' } ] });\n");
  index.reindexPath(pom, 'pom');
  save('Face', "foam.INTERFACE({ package: 'lsp.rebuild', name: 'Face' });\n" + gives('FaceMore', 'lsp.rebuild.Face', "constants: { LSP_FACE: [ 0 ] }"));
  save('Target', "foam.CLASS({ package: 'foam.lang', name: 'LspTarget', implements: [ 'lsp.rebuild.Face' ], methods: [ function lspUnit() {} ] });\n");
  save('Twin', gives('Pair', 'foam.lang.LspTarget', "constants: { LSP_PAIR: [ 0 ] }"));
  foam.lookup('foam.lang.LspTarget');
  var clashes = [ refusedBy('Pair', 'LSP_PAIR'), refusedBy('Lone', 'LSP_FACE'), refusedBy('Lone', 'LSP_UNIT') ];
  test(clashes.join() === 'true,true,false', 'a constant is refused when its twin in another file or a refinement of an interface has it, and not for a method of that name (got ' + clashes + ')');
  save('Twin', '');
  save('Target', '');
  save('Face', '');
  fs.writeFileSync(pom, 'foam.POM({ files: [] });\n');
  index.reindexPath(pom, 'pom');

  // Core files that a checkout changed under a running server, and during its start.
  var onDisk = function(edits, run) {
    var read = fs.readFileSync;
    fs.readFileSync = function(p) {
      var text = read.apply(fs, arguments);
      return edits[p] && typeof text === 'string' ? edits[p](text) : text;
    };
    console.error = function() {};
    try { run(); }
    finally { fs.readFileSync = read; console.error = logged; }
  };
  var langFile = function(n) { return path.join(h.roots.foam3, 'src/foam/lang', n + '.js'); };
  var switched = function(name) {
    var edits = {};
    edits[langFile('Slot')]     = function(t) { return t.replace(/(name: 'SimpleSlot',[^]*?methods: \[)/, '$1 function ' + name + '() {},'); };
    edits[langFile('Currency')] = function(t) { return t.replace('constants: {', 'constants: { ' + name + ': 1,'); };
    edits[langFile('FObjectArray')] = function(t) { return t; };
    return edits;
  };
  var hasNow = function(name) { return [ foam.lang.SimpleSlot, foam.lang.PromiseSlot, foam.lang.Currency ].map(function(c) { return !! c.getAxiomByName(name); }).join(); };
  index.snapshotRegistered();
  var edits = switched('LSP_SWITCHED');
  onDisk(edits, function() {
    Object.keys(edits).forEach(function(p) { index.registeredStats_[p] = 'changed'; });
    index.reregisterChanged();
  });
  test(hasNow('LSP_SWITCHED') === 'true,true,true', 'core files changed on disk show, in the classes built on them too (got ' + hasNow('LSP_SWITCHED') + ')');
  edits = switched('LSP_STARTED');
  onDisk(edits, function() { index.catchUp(Object.keys(edits).map(function(p) { return { abs: p }; })); });
  test(hasNow('LSP_STARTED') === 'true,true,true' && hasNow('LSP_SWITCHED') === 'false,false,false', 'and those changed during the start (got ' + hasNow('LSP_STARTED') + ' / ' + hasNow('LSP_SWITCHED') + ')');
  saveLang('Slot');

  // Core classes changed together with what they are built from, the child's file first: another core
  // class, and a class the LSP does not run on. There and back.
  var batch = function(texts) {
    index.reregisterFiles(Object.keys(texts).map(function(n) {
      var file = path.join(tmpDir, n + '.js');
      fs.writeFileSync(file, texts[n]);
      index.reindexPath(file, 'class');
      return { models: index.runModels_(texts[n]), filePath: file };
    }));
  };
  var family = function(name) {
    return {
      Leaf: inLang('LspLeaf', "extends: 'foam.lang.LspStem', properties: [ 'leaf' ]"),
      Stem: inLang('LspStem', "mixins: [ 'lsp.rebuild.Soil' ], properties: [ 'stem' ]"),
      Soil: model('Soil', "properties: [ '" + name + "' ]")
    };
  };
  var grown = [ 'one', 'two', 'one' ].map(function(name) {
    batch(family(name));
    var leaf = foam.lookup('foam.lang.LspLeaf');
    return [ 'one', 'two' ].filter(function(n) { return leaf.getAxiomByName(n); }).join('+');
  });
  test(grown.join() === 'one,two,one', 'core classes changed in one batch with what they are built from hold its new version (got ' + grown + ')');

  // The refinement of a mixin stands in the file of the class that mixes it in, and a file before that needs the class.
  save('Base', inLang('LspBase', "properties: [ 'base' ]"));
  batch({
    User: inLang('LspUser', "mixins: [ 'foam.lang.LspMid' ]"),
    Mid:  "foam.CLASS({ package: 'lsp.rebuild', name: 'LspBaseMore', refines: 'foam.lang.LspBase', properties: [ 'more' ] });\n" + inLang('LspMid', "mixins: [ 'foam.lang.LspBase' ]")
  });
  var mixed = [ 'LspMid', 'LspUser' ].map(function(n) { return !! foam.lookup('foam.lang.' + n).getAxiomByName('more'); });
  test(mixed.join() === 'true,true', 'nor do they miss a refinement of their mixin that came with them (got ' + mixed + ')');

  // A parent that lost a property: the classes built before still have it, and no parent does.
  save('Lost', inLang('LspLost', "properties: [ 'kept', 'lost' ]"));
  save('LostChild', model('LostChild', "extends: 'foam.lang.LspLost'"));
  var lostChild = foam.lookup('lsp.rebuild.LostChild');
  save('Lost', inLang('LspLost', "properties: [ 'kept' ]"));
  test(index.findPropertySource_(lostChild, 'kept') === 'foam.lang.LspLost' && index.findPropertySource_(lostChild, 'lost') === 'foam.lang.FObject',
    'where a property of a class comes from has an answer when its parent no longer has it');

  // Every file of a class the LSP runs on, saved as it is, twice and then all at once: no class loses an axiom, and the class of each axiom
  // is the one registered now. Import and FObjectArray do not build again (see replaceRunning_).
  var keeps = index.lspRuns_(), cache = foam.__context__.__cache__;
  var built = Object.keys(cache).filter(function(id) { return ! foam.Function.isInstance(cache[id]); });
  var held = function() {
    var out = new Map();
    built.forEach(function(id) {
      var map = ( foam.maybeLookup(id) || {} ).axiomMap_;
      for ( var name in map ) {
        var type = map[name].cls_ && map[name].cls_.id, cls = type && foam.maybeLookup(type);
        out.set(id + '.' + name, type + ( cls && ( cls !== map[name].cls_ || ! cls.isInstance(map[name]) ) ? ', an older one' : '' ));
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
  for ( var round = 0 ; round < 2 ; round++ ) sources.forEach(function(p) { index.reregisterModels(index.runModels_(fs.readFileSync(p, 'utf8')), p); });
  index.catchUp(Array.from(sources).map(function(p) { return { abs: p }; }));
  console.error = logged;
  var now = held();
  was.forEach(function(type, key) { if ( now.get(key) !== type ) differ.push(key + ': ' + type + ' / ' + now.get(key)); });
  test(sources.size > 50 && was.size > 100000 && ! differ.length, 'core files saved as they are change no axiom (' + sources.size + ' files, ' + was.size + ' axioms, ' + differ.length + ' differ: ' + differ.slice(0, 4).join(' | ') + ')');
  // The harness holds the process open.
  process.exit(0);
})();
