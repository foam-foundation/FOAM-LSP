/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */


// Split from testFoamLSP.js — diagnostics tests.
// Shared harness (test/section + boot-time handlers) is required once
// by the entrypoint; this module reads its own copy.

var h = require('./_harness');
var test = h.test, section = h.section;
var index = h.index;
var cache = h.cache, analyzer = h.analyzer;
var completionHandler = h.completionHandler, memberHandler = h.memberHandler;
var hoverHandler = h.hoverHandler, diagHandler = h.diagHandler;
var defHandler = h.defHandler, semanticHandler = h.semanticHandler;
var cssTokenResolver = h.cssTokenResolver;
var path = h.path, fs = h.fs, Q = h.Q;
var TEST_FILES = h.TEST_FILES;
var passes = h.counters.passes, failures = h.counters.failures;  // legacy references; counters live on h.counters
var SFV = h.SFV;

// === DIAGNOSTICS TESTS ===

section('DiagnosticsHandler');
var diagHandler = foam.parse.lsp.handlers.DiagnosticsHandler.create({ index: index });
// buildAddExtractEdit and friends moved to I18nHandler (foam3#5283) — construction
// mirrors diagHandler's above so behavior isn't affected by a different cache instance.
var i18nHandler = foam.parse.lsp.handlers.I18nHandler.create({ index: index });

// Valid file — no errors
var validText = "foam.CLASS({\n  package: 'test',\n  name: 'Valid',\n  extends: 'foam.lang.FObject'\n})";
var diags = diagHandler.handle(validText);

var innerValue = diagHandler.handle("foam.CLASS({\n  package: 'test.diag',\n  name: 'InnerRequires',\n  classes: [ { name: 'Inner', requires: [ 'foam.u2.tag.Button as Btn' ],\n" +
  "    methods: [ function f() { this.Btn.create({ buttonStyle: 'NOPE' }); } ] } ]\n});", 'file:///nowhere/InnerRequires.js');
test(innerValue.some(function(d) { return d.message.indexOf("'NOPE' is not a valid") === 0; }),
  'diagnostics: an inner class\'s own requires: says what is created');
var errors = diags.filter(function(d) { return d.severity <= 2; });
test(errors.length === 0, 'Valid file has no errors/warnings');

// Invalid extends
var invalidText = "foam.CLASS({\n  extends: 'foo.bar.Missing'\n})";
var diags2 = diagHandler.handle(invalidText);
test(diags2.some(function(d) { return d.message.indexOf('Missing') !== -1; }), 'Flags unknown extends class');

// Valid property type (full path) — should NOT be flagged
var validPropText = "foam.CLASS({\n  properties: [\n    { class: 'foam.lang.FObjectProperty', name: 'x' }\n  ]\n})";
var diags3 = diagHandler.handle(validPropText);
var propErrors = diags3.filter(function(d) { return d.message.indexOf('FObjectProperty') !== -1; });
test(propErrors.length === 0, 'foam.lang.FObjectProperty NOT flagged as unknown');

// Valid property type (short name) — should NOT be flagged
var validShortPropText = "foam.CLASS({\n  properties: [\n    { class: 'String', name: 'x' }\n  ]\n})";
var diags3b = diagHandler.handle(validShortPropText);
var shortPropErrors = diags3b.filter(function(d) { return d.message.indexOf('String') !== -1; });
test(shortPropErrors.length === 0, 'String NOT flagged as unknown');

// Constants strings — should NOT be flagged
var constantsText = "foam.CLASS({\n  constants: [\n    { name: 'MACROS', value: ['DisplayWidth.XS', 'primary1'] }\n  ]\n})";
var diags4 = diagHandler.handle(constantsText);
test(diags4.filter(function(d) { return d.message.indexOf('DisplayWidth') !== -1; }).length === 0,
  'DisplayWidth.XS in constants NOT flagged');

// Requires with 'as' alias — should NOT flag the aliased class as unknown
var aliasText = "foam.CLASS({\n  requires: [\n    'foam.parse.Suggestion as Sug'\n  ]\n})";
var aliasDiags = diagHandler.handle(aliasText);
var aliasErrors = aliasDiags.filter(function(d) { return d.message.indexOf('Suggestion') !== -1; });
test(aliasErrors.length === 0, 'Requires with as alias NOT flagged as unknown');

// Requires with 'as' alias for unknown class — SHOULD flag it
var unknownAliasText = "foam.CLASS({\n  requires: [\n    'foo.bar.Missing as M'\n  ]\n})";
var unknownAliasDiags = diagHandler.handle(unknownAliasText);
test(unknownAliasDiags.some(function(d) { return d.message.indexOf('Missing') !== -1; }), 'Unknown class with as alias IS flagged');

// Interface javaGetter referencing own property — should NOT be flagged
var ifaceText = 'foam.INTERFACE({ package: ' + Q + 'test' + Q + ', name: ' + Q + 'MyAware' + Q + ', properties: [{ class: ' + Q + 'String' + Q + ', name: ' + Q + 'fileDate' + Q + ', javaGetter: ' + Q + 'return getFileDate();' + Q + ' }] })';
var ifaceDiags = diagHandler.handle(ifaceText);
var ifaceGetterErrors = ifaceDiags.filter(function(d) { return d.message.indexOf('fileDate') !== -1; });
test(ifaceGetterErrors.length === 0, 'Interface own property getter NOT flagged');

// Test getImplementors
var implementors = index.getImplementors('foam.core.auth.CreatedByAware');
test(implementors.length > 0, 'getImplementors finds classes implementing CreatedByAware: ' + implementors.length);

// === Per-class cssTokens loaded into the resolver (issue #5032) ===
section('CSSTokenResolver — per-class cssTokens (issue #5032)');

// Tabs.js declares `tabActiveColor` in BOTH sibling classes (Tabs and
// SegmentedTabs, deliberately different defaults since 088b7d9d6a) — legal
// per-class FOAM tokens sharing a name. The flat map's `source` is the
// last installer under the deterministic sort (foam.u2.Tabs), and
// `sources` must record every declaring class.
test(cssTokenResolver.tokenExists('tabActiveColor'),
  'Per-class token `tabActiveColor` (Tabs.js) is loaded');
var tabInfo = cssTokenResolver.getTokenInfo('tabActiveColor');
test(tabInfo && tabInfo.source === 'foam.u2.Tabs',
  'Per-class token `tabActiveColor` flat-map source is foam.u2.Tabs (deterministic sort)');
test(tabInfo && Array.isArray(tabInfo.sources) &&
  tabInfo.sources.indexOf('foam.u2.Tabs') !== -1 &&
  tabInfo.sources.indexOf('foam.u2.SegmentedTabs') !== -1,
  'sources records BOTH sibling declaring classes');
test(tabInfo && tabInfo.type === 'ColorToken',
  'Per-class token `tabActiveColor` type is ColorToken');

// CheckBox.js defines `checkboxColor`.
test(cssTokenResolver.tokenExists('checkboxColor'),
  'Per-class token `checkboxColor` (CheckBox.js) is loaded');
var cbInfo = cssTokenResolver.getTokenInfo('checkboxColor');
test(cbInfo && cbInfo.source === 'foam.u2.CheckBox',
  'Per-class token `checkboxColor` source is foam.u2.CheckBox');

// Project-wide CSSTokens still wins over collisions.
var primaryInfo = cssTokenResolver.getTokenInfo('primary400');
test(primaryInfo && primaryInfo.source === 'foam.u2.CSSTokens',
  'Global token `primary400` still owned by foam.u2.CSSTokens');

// ColorToken suffix tokens — installInClass adds `$hover`, `$active`,
// `$disabled`, `$foreground` and combos via Object.defineProperty. The
// resolver picks them up by walking the class's own properties (rather
// than `getOwnAxiomsByClass`, which misses non-registered axioms) and
// delegates resolution to foam.CSS.returnTokenValue.
test(cssTokenResolver.tokenExists('primary400$hover'),
  'ColorToken suffix: $primary400$hover registered');
test(cssTokenResolver.tokenExists('primary400$foreground'),
  'ColorToken suffix: $primary400$foreground registered');
test(cssTokenResolver.tokenExists('primary400$disabled$foreground'),
  'ColorToken suffix: $primary400$disabled$foreground registered');

var fgVal = cssTokenResolver.resolveTokenValue('primary400$foreground');
test(fgVal && /^#[0-9A-Fa-f]+$/.test(fgVal),
  'ColorToken suffix: $primary400$foreground resolves to a hex color (got ' + fgVal + ')');

// Per-class ColorToken suffixes (Tabs.tabActiveColor) — same path through
// foam.CSS, so per-class works without any additional special-casing.
test(cssTokenResolver.tokenExists('tabActiveColor$foreground'),
  'ColorToken suffix: per-class $tabActiveColor$foreground registered');

// Diagnostic regex must match the full `$base$suffix` chain as ONE token,
// not split it into `$base` (known) and `$suffix` (unknown). Using a real
// per-class ColorToken (foam.u2.tag.Button — buttonPrimaryColor) so the
// scenario mirrors the editor case.
var compoundCssDiag = foam.parse.lsp.handlers.DiagnosticsHandler.create({
  index: index, cssTokenResolver: cssTokenResolver
});
var compoundSrc =
  "foam.CLASS({\n  package: 'test',\n  name: 'CompoundUser',\n" +
  "  css: `\n    ^ { color: $buttonPrimaryColor$foreground; }\n  `\n})";
var compoundDiags = compoundCssDiag.handle(compoundSrc);
test(compoundDiags.every(function(d) { return d.message.indexOf('$foreground') === -1; }),
  'CSS token diagnostic: $foreground suffix not flagged as standalone unknown token');
test(compoundDiags.every(function(d) { return d.message.indexOf('Unknown CSS token') === -1; }),
  'CSS token diagnostic: $buttonPrimaryColor$foreground recognized as a known compound token');

// === LSP #4993 Fix 3: user-defined cssTokens not flagged as unknown ===
section('DiagnosticsHandler — local cssTokens (issue #4993)');
var diagWithTokens = foam.parse.lsp.handlers.DiagnosticsHandler.create({
  index: index,
  cssTokenResolver: cssTokenResolver
});

var localTokenSrc =
  "foam.CLASS({\n" +
  "  package: 'test',\n  name: 'LocalTokenUser',\n" +
  "  cssTokens: [\n    { name: 'tooltipBackground', value: '#eeeeee' }\n  ],\n" +
  "  css: `\n    ^ { background: $tooltipBackground; color: $white; }\n  `\n" +
  "})";
var localDiags = diagWithTokens.handle(localTokenSrc);
test(localDiags.filter(function(d) { return d.message.indexOf('tooltipBackground') !== -1; }).length === 0,
  'Local cssTokens: $tooltipBackground NOT flagged as unknown');
test(localDiags.filter(function(d) { return d.message.indexOf('Unknown CSS token') !== -1 && d.message.indexOf('nonExistent') !== -1; }).length === 0,
  'Local cssTokens: unrelated tokens untouched');

var unknownTokenSrc =
  "foam.CLASS({\n  package: 'test',\n  name: 'UnknownTokenUser',\n" +
  "  cssTokens: [\n    { name: 'fooBg', value: '#ffffff' }\n  ],\n" +
  "  css: `\n    ^ { background: $nonExistent; }\n  `\n})";
var unknownDiags = diagWithTokens.handle(unknownTokenSrc);
test(unknownDiags.some(function(d) { return d.message.indexOf('nonExistent') !== -1 && d.message.indexOf('Unknown CSS token') !== -1; }),
  'Local cssTokens: $nonExistent still flagged');

// === LSP #4993 Fix 4: unused ^classname in css: ===


// === LSP #4993 Fix 4: unused ^classname in css: ===
section('DiagnosticsHandler — unused ^classname (issue #4993)');
var unusedSrc =
  "foam.CLASS({\n  package: 'test',\n  name: 'UnusedCss',\n" +
  "  css: `\n    ^foo { color: red; }\n    ^bar { color: blue; }\n  `,\n" +
  "  methods: [\n" +
  "    function render() { this.addClass(this.myClass('foo')); }\n" +
  "  ]\n})";
var unusedDiags = diagWithTokens.handle(unusedSrc);
var unusedWarns = unusedDiags.filter(function(d) { return /Unused CSS class/.test(d.message); });
test(unusedWarns.length === 1, 'Unused ^classname: exactly one unused class flagged');
test(unusedWarns.some(function(d) { return d.message.indexOf("'^bar'") !== -1; }),
  'Unused ^classname: ^bar (unused) is flagged');
test(! unusedWarns.some(function(d) { return d.message.indexOf("'^foo'") !== -1; }),
  'Unused ^classname: ^foo (applied via myClass) is NOT flagged');

test(diagWithTokens.handle(unusedSrc.replace("'UnusedCss'", "''")).some(function(d) { return d.message.indexOf("'^bar'") !== -1; }),
  'Unused ^classname: a class whose name is still empty keeps its diagnostics');
test(diagWithTokens.handle(unusedSrc.replace("package: 'test',\n  name: 'UnusedCss'", "name: 5")).some(function(d) { return d.message.indexOf("'^bar'") !== -1; }),
  'and so does one whose name is no string');
var unnamed = diagWithTokens.handle("foam.CLASS({\n  package: 'test',\n  name: '',\n  tableColumns: [ 'gone' ],\n  properties: [ { name: 'a', expression: function(lost) {} } ],\n" +
  "  classes: [ { name: 'Int', properties: [ { name: 'b', expression: function(label) {} } ] } ]\n})").map(function(d) { return d.message; });
test([ "'gone' does not exist on this class", "'lost' does not exist on this class", "'label' does not exist on Int" ].every(function(end) {
  return unnamed.some(function(m) { return m.endsWith(end); }); }), 'a message about a class without a name does not call it null: ' + unnamed.join(' | '));

var protoCss = diagWithTokens.handle(unusedSrc.replace('^bar', '^toString'));
test(protoCss.some(function(d) { return d.message.indexOf("'^toString'") !== -1; }),
  'Unused ^classname: a name of Object.prototype is flagged like any other');

// === issue #5092: pseudo-selector occurrences of an unused class ===
// Every occurrence of an unused ^name gets its own diagnostic — including
// ^name:hover / ^name p — not just the first selector it appears in.
var pseudoSrc =
  "foam.CLASS({\n  package: 'test',\n  name: 'PseudoCss',\n" +
  "  css: `\n    ^used { color: red; }\n    ^used:hover { color: pink; }\n" +
  "    ^dead { padding: 4px; }\n    ^dead:hover { background: blue; }\n    ^dead p { margin: 0; }\n  `,\n" +
  "  methods: [\n" +
  "    function render() { this.addClass(this.myClass('used')); }\n" +
  "  ]\n})";
var pseudoDiags = diagWithTokens.handle(pseudoSrc);
var pseudoWarns = pseudoDiags.filter(function(d) { return /Unused CSS class '\^dead'/.test(d.message); });
test(pseudoWarns.length === 3,
  'Unused ^classname #5092: all 3 occurrences of ^dead flagged (base, :hover, descendant)');
var pseudoLines = pseudoWarns.map(function(d) { return d.range.start.line; }).sort();
test(pseudoLines.length === 3 && pseudoLines[0] !== pseudoLines[1] && pseudoLines[1] !== pseudoLines[2],
  'Unused ^classname #5092: diagnostics land on 3 distinct selector lines');
test(! pseudoDiags.some(function(d) { return /Unused CSS class '\^used'/.test(d.message); }),
  'Unused ^classname #5092: ^used and ^used:hover NOT flagged (class is applied)');

// << is the same shorthand as ^, so an unused <<name is flagged too, under its own spelling.
var selfSrc =
  "foam.CLASS({\n  package: 'test',\n  name: 'SelfCss',\n" +
  "  css: `\n    <<foo { color: red; }\n    <<bar { color: blue; }\n  `,\n" +
  "  methods: [\n" +
  "    function render() { this.addClass(this.myClass('foo')); }\n" +
  "  ]\n})";
var selfWarns = diagWithTokens.handle(selfSrc).filter(function(d) { return /Unused CSS class/.test(d.message); });
test(selfWarns.length === 1 && selfWarns[0].message.indexOf("'<<bar'") !== -1,
  'Unused <<classname: <<bar is flagged, <<foo (applied via myClass) is not');

// A selector '^' is deprecated for '<<'; the ^ of [class^=x] and a '^' in a string are not the shorthand.
var caretSrc =
  "foam.CLASS({\n  package: 'test',\n  name: 'CaretCss',\n" +
  "  css: `\n    ^a { color: red; }\n    <<b { color: blue; }\n" +
  "    [class^=x] { content: '^'; }\n  `\n})";
var caretDiags = diagWithTokens.handle(caretSrc).filter(function(d) { return d.code === 'deprecated-css-caret'; });
test(caretDiags.length === 1 && caretDiags[0].range.start.line === 4 && caretDiags[0].severity === 4,
  "Deprecated '^': only the ^ of ^a is flagged, as a hint");

// Two classes in one file with the same css: text. Each block gets its own hint.
var twinCssSrc =
  "foam.CLASS({\n  package: 'test',\n  name: 'TwinCssA',\n" +
  "  css: `\n    ^a { color: red; }\n  `\n})\n" +
  "foam.CLASS({\n  package: 'test',\n  name: 'TwinCssB',\n" +
  "  css: `\n    ^a { color: red; }\n  `\n})";
var twinLines = diagWithTokens.handle(twinCssSrc, 'file:///tmp/lsptest-twin-css.js')
  .filter(function(d) { return d.code === 'deprecated-css-caret'; })
  .map(function(d) { return d.range.start.line; });
test(twinLines.length === 2 && twinLines.indexOf(4) !== -1 && twinLines.indexOf(11) !== -1,
  "Deprecated '^': two classes with the same css: each get their own hint (got lines " + twinLines.join(',') + ')');

// Dynamic myClass(var) → suppress unused-class diagnostics entirely
var dynamicSrc =
  "foam.CLASS({\n  package: 'test',\n  name: 'DynamicMyClass',\n" +
  "  css: `\n    ^alpha { color: red; }\n    ^beta { color: blue; }\n  `,\n" +
  "  methods: [\n" +
  "    function render(tag) { this.addClass(this.myClass(tag)); }\n" +
  "  ]\n})";
var dynamicDiags = diagWithTokens.handle(dynamicSrc);
test(dynamicDiags.filter(function(d) { return /Unused CSS class/.test(d.message); }).length === 0,
  'Unused ^classname: dynamic myClass(arg) suppresses all unused-class warnings');

// === LSP #4993 Fix 1: go-to-definition follows FObjectProperty of: ===


// === RAW CSS VALUE DIAGNOSTICS ===

section('Raw CSS Value Diagnostics');

// Hex color in css: template string — should warn
var hexCssText = "foam.CLASS({\n  package: 'test',\n  name: 'HexTest',\n  css: `\n    ^ { color: #FF0000; }\n  `\n})";
var hexDiags = diagHandler.handle(hexCssText);
test(hexDiags.some(function(d) { return /raw color/i.test(d.message) && d.message.indexOf('#FF0000') !== -1; }), 'Raw CSS: hex color in css: flagged');

// rgb() in css: — should warn
var rgbCssText = "foam.CLASS({\n  package: 'test',\n  name: 'RgbTest',\n  css: `\n    ^ { background-color: rgb(255, 0, 0); }\n  `\n})";
var rgbDiags = diagHandler.handle(rgbCssText);
test(rgbDiags.some(function(d) { return /raw color/i.test(d.message) && d.message.indexOf('rgb(') !== -1; }), 'Raw CSS: rgb() in css: flagged');

// $token reference — should NOT warn
var tokenCssText = "foam.CLASS({\n  package: 'test',\n  name: 'TokenTest',\n  css: `\n    ^ { color: $primary400; }\n  `\n})";
var tokenDiags = diagHandler.handle(tokenCssText);
var tokenRawWarns = tokenDiags.filter(function(d) { return /raw color/i.test(d.message); });
test(tokenRawWarns.length === 0, 'Raw CSS: $token NOT flagged');

// Non-color property — should NOT warn
var widthCssText = "foam.CLASS({\n  package: 'test',\n  name: 'WidthTest',\n  css: `\n    ^ { width: 100px; height: 50px; }\n  `\n})";
var widthDiags = diagHandler.handle(widthCssText);
var widthRawWarns = widthDiags.filter(function(d) { return /raw color/i.test(d.message); });
test(widthRawWarns.length === 0, 'Raw CSS: width/height NOT flagged');

// Hex color in enum property value — should warn
var enumCssText = "foam.ENUM({\n  package: 'test',\n  name: 'LogLevel',\n  values: [\n    { name: 'ERROR', color: '#FF0000' }\n  ]\n})";
var enumDiags = diagHandler.handle(enumCssText);
test(enumDiags.some(function(d) { return /raw color/i.test(d.message); }), 'Raw CSS: hex in enum color property flagged');

// 3-char hex — should warn
var hex3CssText = "foam.CLASS({\n  package: 'test',\n  name: 'Hex3Test',\n  css: `\n    ^ { border-color: #F00; }\n  `\n})";
var hex3Diags = diagHandler.handle(hex3CssText);
test(hex3Diags.some(function(d) { return /raw color/i.test(d.message); }), 'Raw CSS: 3-char hex flagged');

// === css: checks read the CSS grammar ===
section('DiagnosticsHandler — css via grammar');

var cssGrammarDiag = foam.parse.lsp.handlers.DiagnosticsHandler.create({
  index: index, cssTokenResolver: cssTokenResolver
});
// css: starts on line 3, so its first line is line 4 (0-based).
function cssModel(name, lines) {
  return "foam.CLASS({\n  package: 'test',\n  name: '" + name + "',\n  css: `\n" +
    lines.map(function(l) { return '    ' + l; }).join('\n') + "\n  `\n})";
}
function cssDiags(name, lines, opt_handler) {
  return ( opt_handler || cssGrammarDiag ).handle(cssModel(name, lines));
}
function withMsg(diags, re) { return diags.filter(function(d) { return re.test(d.message); }); }

test(foam.maybeLookup('foam.u2.parse.CSSParser') != null,
  'css grammar: foam.u2.parse.CSSParser is in the registry the LSP boots');

// (a) a $name in a comment or a string is not a token reference
var hidden = cssDiags('CssHidden', [
  '^ { color: $primary400; /* was $noSuchTokenA */ content: "$noSuchTokenB"; }'
]);
test(withMsg(hidden, /Unknown CSS token/).length === 0,
  'css grammar: $name inside /* comment */ and "string" is not an unknown token');

// (b) chain still one name; a real unknown still reported at its own span
var chain = cssDiags('CssChain', [
  '^ { color: $primary400$foreground; background: $noSuchTokenC; }'
]);
var chainUnknown = withMsg(chain, /Unknown CSS token/);
test(chainUnknown.length === 1 && chainUnknown[0].message.indexOf("'$noSuchTokenC'") !== -1,
  'css grammar: $primary400$foreground passes, $noSuchTokenC is the only unknown');
var chainLine = '    ^ { color: $primary400$foreground; background: $noSuchTokenC; }';
test(chainUnknown.length === 1 && chainUnknown[0].range.start.line === 4 &&
  chainUnknown[0].range.start.character === chainLine.indexOf('$noSuchTokenC') &&
  chainUnknown[0].range.end.character === chainLine.indexOf('$noSuchTokenC') + '$noSuchTokenC'.length,
  'css grammar: unknown token range covers exactly $noSuchTokenC');

// Class-scoped token: resolved through the named class at runtime, which
// the name-keyed resolver cannot see, so no report (the old regex said '$foam').
var scoped = cssDiags('CssScoped', [ '^ { color: $foam.u2.Tabs.tabActiveColor; }' ]);
test(withMsg(scoped, /Unknown CSS token/).length === 0,
  'css grammar: class-scoped $foam.u2.Tabs.tabActiveColor is not reported');

// (c) raw colours: value components only
var raw = cssDiags('CssRaw', [
  '^ { color: #fff; }',
  '^x { background: url(data:image/svg+xml;utf8,#fff) no-repeat; }',
  '^y { color: var(--ink, #000); border: 1px solid rgb(0, 0, 0); }'
]);
var rawWarns = withMsg(raw, /raw color/i);
test(rawWarns.some(function(d) { return d.message.indexOf("'#fff'") !== -1 && d.range.start.line === 4; }),
  'css grammar: raw #fff in color: is reported');
test(! rawWarns.some(function(d) { return d.range.start.line === 5; }),
  'css grammar: #fff inside url(data:...) is not reported');
test(! rawWarns.some(function(d) { return d.message.indexOf('#000') !== -1; }),
  'css grammar: #000 as a var() fallback is not reported');
test(rawWarns.some(function(d) { return d.message.indexOf('rgb(0, 0, 0)') !== -1 && d.range.start.line === 6; }),
  'css grammar: rgb() in border: is reported');

// Every raw colour in a value is reported, not just the first (the old
// regex stopped after one), including those inside a gradient function.
var everyRaw = withMsg(cssDiags('CssEveryRaw', [
  '^ { border: 1px solid #fff; background: #aaa linear-gradient(#bbb, rgb(1,2,3)); }'
]), /raw color/i);
test(everyRaw.length === 4,
  'css grammar: all 4 raw colours in border/background are reported (got ' + everyRaw.length + ')');

// Only selector carets name a class: a '^' in a comment, a string or the
// '^=' of an attribute selector is not an unused class.
var ghosts = cssDiags('CssGhostCarets', [
  '/* ^ghost */',
  '^ { content: "^ghost2"; }',
  '[class^=ghost3] { color: $primary400; }'
]);
test(withMsg(ghosts, /Unused CSS class/).length === 0,
  'css grammar: carets in a comment, a string and [class^=x] are not unused classes');

// A '//' inside a quoted attribute value is a string, not a line comment.
var quotedSlashes = cssDiags('CssQuotedSlashes', [ '^ a[href^="//cdn"] { color: $primary400; }' ]);
test(withMsg(quotedSlashes, /^CSS syntax:/).length === 0,
  'css grammar: // inside a quoted attribute selector is no CSS syntax diagnostic');

// (d) syntax errors, each on its own line
var lineComment = withMsg(cssDiags('CssSlashes', [
  '^ {',
  '  // old rule',
  '  color: red;',
  '}',
  '// note',
  '^title { color: red; }'
]), /^CSS syntax:/);
test(lineComment.length === 2 && lineComment[0].range.start.line === 5 && lineComment[1].range.start.line === 8,
  'css grammar: a // line in a block and before a rule are both CSS syntax diagnostics (lines ' +
    lineComment.map(function(d) { return d.range.start.line; }) + ')');
test(lineComment.every(function(d) { return d.severity === 1 && d.message.indexOf("'//'") !== -1; }),
  'css grammar: // diagnostics are errors that name the // comment');
test(lineComment.every(function(d) { return d.range.start.line === d.range.end.line; }),
  'css grammar: a syntax diagnostic stays on one line');

var missingSemi = withMsg(cssDiags('CssNoSemi', [
  '^ {',
  '  color: red',
  '  margin: 0;',
  '}'
]), /^CSS syntax:/);
test(missingSemi.length === 1 && missingSemi[0].range.start.line === 6 && missingSemi[0].severity === 1,
  'css grammar: missing ; before the next declaration reported on that declaration\'s line');

var stray = withMsg(cssDiags('CssStray', [
  '^ { color: red; }',
  '}'
]), /^CSS syntax:/);
test(stray.length === 1 && stray[0].range.start.line === 5 && /Unexpected \}/.test(stray[0].message),
  'css grammar: stray } reported on its line');

var openStr = withMsg(cssDiags('CssOpenString', [ '^ { content: "abc; }' ]), /^CSS syntax:/);
test(openStr.some(function(d) { return d.message === 'CSS syntax: Unclosed string' && d.severity === 2; }),
  'css grammar: an unclosed string is a WARNING "Unclosed string"');

// (e) statement-level %CUSTOMCSS% is a placeholder, not an error
var placeholder = cssDiags('CssPlaceholder', [ '^ { color: $primary400; }', '%CUSTOMCSS%' ]);
test(withMsg(placeholder, /^CSS syntax:|Unknown CSS token/).length === 0,
  'css grammar: statement-level %CUSTOMCSS% produces no diagnostic');

// diagnostics.cssSyntax: false silences only the syntax diagnostics
var cssSyntaxOff = foam.parse.lsp.handlers.DiagnosticsHandler.create({
  index: index, cssTokenResolver: cssTokenResolver,
  featureConfig: { enabled: function(f) { return f !== 'diagnostics.cssSyntax'; } }
});
var offDiags = cssDiags('CssSyntaxOff', [ '^ { color: #fff }', '}' ], cssSyntaxOff);
test(withMsg(offDiags, /^CSS syntax:/).length === 0 && withMsg(offDiags, /raw color/i).length === 1,
  'css grammar: diagnostics.cssSyntax off drops syntax diagnostics, raw-colour check stays');

// === EXPRESSION PARAMETER VALIDATION ===



// === EXPRESSION PARAMETER VALIDATION ===

section('Expression Parameter Validation');

// Register test models for expression chain validation
foam.CLASS({
  package: 'foam.parse.lsp.test',
  name: 'ExprParent',
  properties: [
    { class: 'String', name: 'title' },
    {
      class: 'FObjectProperty',
      of: 'foam.parse.lsp.test.ExprChild',
      name: 'child'
    },
    { class: 'Boolean', name: 'isActive' }
  ]
});

foam.CLASS({
  package: 'foam.parse.lsp.test',
  name: 'ExprChild',
  properties: [
    { class: 'String', name: 'label' },
    { class: 'Int', name: 'count' }
  ]
});

// Valid simple property — no warning
var exprValidText = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ExprParent',\n  properties: [\n    { class: 'String', name: 'title' },\n    { class: 'FObjectProperty', of: 'foam.parse.lsp.test.ExprChild', name: 'child' },\n    { class: 'Boolean', name: 'isActive' },\n    { name: 'computed', expression: function(title, isActive) { return title + isActive; } }\n  ]\n})";
var exprValidDiags = diagHandler.handle(exprValidText);
var exprTitleWarns = exprValidDiags.filter(function(d) { return d.message.indexOf("'title'") !== -1 && d.message.indexOf('does not exist') !== -1; });
test(exprTitleWarns.length === 0, 'Expression: valid property title NOT flagged');

// Invalid property name — should warn
var exprInvalidText = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ExprParent',\n  properties: [\n    { class: 'String', name: 'title' },\n    { name: 'computed', expression: function(title, nonExistent) { return title; } }\n  ]\n})";
var exprInvalidDiags = diagHandler.handle(exprInvalidText);
test(exprInvalidDiags.some(function(d) { return d.message.indexOf('nonExistent') !== -1 && d.message.indexOf('does not exist') !== -1; }), 'Expression: invalid property nonExistent IS flagged');

// Slot access suffix $ — should validate base name
var exprSlotText = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ExprParent',\n  properties: [\n    { class: 'Boolean', name: 'isActive' },\n    { name: 'computed', expression: function(isActive$) { return isActive$; } }\n  ]\n})";
var exprSlotDiags = diagHandler.handle(exprSlotText);
var exprSlotWarns = exprSlotDiags.filter(function(d) { return d.message.indexOf('isActive') !== -1 && d.message.indexOf('does not exist') !== -1; });
test(exprSlotWarns.length === 0, 'Expression: isActive$ (slot suffix) NOT flagged');

// Deep $ chain — valid path
var exprChainText = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ExprParent',\n  properties: [\n    { class: 'FObjectProperty', of: 'foam.parse.lsp.test.ExprChild', name: 'child' },\n    { name: 'computed', expression: function(child$label) { return child$label; } }\n  ]\n})";
var exprChainDiags = diagHandler.handle(exprChainText);
var exprChainWarns = exprChainDiags.filter(function(d) { return d.message.indexOf('does not exist') !== -1 && (d.message.indexOf('child') !== -1 || d.message.indexOf('label') !== -1); });
test(exprChainWarns.length === 0, 'Expression: valid chain child$label NOT flagged');

// Deep $ chain — invalid segment
var exprBadChainText = "foam.CLASS({\n  package: 'foam.parse.lsp.test',\n  name: 'ExprParent',\n  properties: [\n    { class: 'FObjectProperty', of: 'foam.parse.lsp.test.ExprChild', name: 'child' },\n    { name: 'computed', expression: function(child$bogus) { return child$bogus; } }\n  ]\n})";
var exprBadChainDiags = diagHandler.handle(exprBadChainText);
test(exprBadChainDiags.some(function(d) { return d.message.indexOf('bogus') !== -1 && d.message.indexOf('does not exist') !== -1; }), 'Expression: invalid chain segment bogus IS flagged');

// Unresolvable type — should NOT flag further segments (no false positives)
var exprStringChainText = "foam.CLASS({\n  package: 'test',\n  name: 'StrChainTest',\n  properties: [\n    { class: 'String', name: 'title' },\n    { name: 'computed', expression: function(title$length) { return title$length; } }\n  ]\n})";
var exprStrDiags = diagHandler.handle(exprStringChainText);
var exprStrWarns = exprStrDiags.filter(function(d) { return d.message.indexOf('length') !== -1 && d.message.indexOf('does not exist') !== -1; });
test(exprStrWarns.length === 0, 'Expression: unresolvable chain stops validation (no false positive on String$length)');

// Multi-model file — expression params should NOT bleed across models
var multiModelText = "foam.CLASS({\n  package: 'test',\n  name: 'ModelA',\n  properties: [\n    { class: 'String', name: 'propA' },\n    { name: 'computed', expression: function(propA) { return propA; } }\n  ]\n})\n\nfoam.CLASS({\n  package: 'test',\n  name: 'ModelB',\n  properties: [\n    { class: 'String', name: 'propB' },\n    { name: 'computed', expression: function(propB) { return propB; } }\n  ]\n})";
var multiDiags = diagHandler.handle(multiModelText);
var multiWarns = multiDiags.filter(function(d) { return d.message.indexOf('does not exist') !== -1 && d.message.indexOf('expression') === -1; });
var propAOnB = multiWarns.filter(function(d) { return d.message.indexOf('propA') !== -1 && d.message.indexOf('ModelB') !== -1; });
var propBOnA = multiWarns.filter(function(d) { return d.message.indexOf('propB') !== -1 && d.message.indexOf('ModelA') !== -1; });
test(propAOnB.length === 0, 'Expression: propA NOT flagged against ModelB (multi-model scoping)');
test(propBOnA.length === 0, 'Expression: propB NOT flagged against ModelA (multi-model scoping)');


// --- Model boundaries: a foam.CLASS( mention must not end the model ---
// "Where does this model's text end?" used to be answered by re-scanning the
// source with a raw regex, so a foam.CLASS( written inside a comment or a
// string cut the model short there and every check below the mention silently
// stopped running. The mention is common: doc comments explain the pattern.

var boundaryCommentText = [
  "foam.CLASS({",
  "  package: 'foam.parse.lsp.test',",
  "  name: 'ExprParent',",
  "  properties: [",
  "    { class: 'String', name: 'title' },",
  "    // see foam.CLASS( for the pattern",
  "    { name: 'computed', expression: function(title, nonExistent) { return title; } }",
  "  ]",
  "})"
].join('\n');
var boundaryCommentDiags = diagHandler.handle(boundaryCommentText);
test(boundaryCommentDiags.some(function(d) {
  return d.message.indexOf('nonExistent') !== -1 && d.message.indexOf('does not exist') !== -1;
}), 'Boundary: bad expression param still flagged below a foam.CLASS( in a comment');

var boundaryStringText = [
  "foam.CLASS({",
  "  package: 'foam.parse.lsp.test',",
  "  name: 'ExprParent',",
  "  properties: [",
  "    { class: 'String', name: 'title', value: 'foam.CLASS(' },",
  "    { name: 'computed', expression: function(title, nonExistent) { return title; } }",
  "  ]",
  "})"
].join('\n');
var boundaryStringDiags = diagHandler.handle(boundaryStringText);
test(boundaryStringDiags.some(function(d) {
  return d.message.indexOf('nonExistent') !== -1 && d.message.indexOf('does not exist') !== -1;
}), 'Boundary: bad expression param still flagged below a foam.CLASS( in a string');

// A mention inside the FIRST model also used to shift every later model's
// recorded start line onto the mention, because that line came from counting
// raw foam.<X>( matches. ModelB then received ModelA's tail as its own text
// and was never validated at all.
var boundaryMultiText = [
  "foam.CLASS({",
  "  package: 'test',",
  "  name: 'ModelA',",
  "  properties: [",
  "    { class: 'String', name: 'propA' },",
  "    // built like foam.CLASS( is",
  "    { name: 'computed', expression: function(propA) { return propA; } }",
  "  ]",
  "})",
  "",
  "foam.CLASS({",
  "  package: 'test',",
  "  name: 'ModelB',",
  "  properties: [",
  "    { class: 'String', name: 'propB' },",
  "    { name: 'computed', expression: function(bogusB) { return bogusB; } }",
  "  ]",
  "})"
].join('\n');
var boundaryMultiDiags = diagHandler.handle(boundaryMultiText);
test(boundaryMultiDiags.some(function(d) {
  return d.message.indexOf('bogusB') !== -1 && d.message.indexOf('does not exist') !== -1;
}), 'Boundary: second model still validated when the first mentions foam.CLASS(');
test(boundaryMultiDiags.filter(function(d) {
  return d.message.indexOf('propA') !== -1 && d.message.indexOf('does not exist') !== -1;
}).length === 0, 'Boundary: propA NOT flagged when a mention shifts model start lines');


// --- The two paths a review round found still reading raw text ---

// A file with a syntax error never executes, so models come from the
// bracket-matching fallback. That fallback found its blocks with a regex of its
// own, so a commented-out call became a real model and took the first line off
// the list — the models behind it all answered with the line in front.
var fallbackText = [
  "// foam.CLASS({ package: 'ghost', name: 'Phantom' })",
  "foam.CLASS({",
  "  package: 'real',",
  "  name: 'Real',",
  "  properties: [",
  "    { class: 'String', name: 'title' },",
  "    { name: 'computed', expression: function(title) { return title; } },",
  "    { name: 'bad', expression: function(nonExistent) { return 1; } }",
  "  ]",
  "});",
  "var broken = ;"
].join('\n');

var fallbackModels = foam.parse.lsp.FileModelCache.create().parseFileModels(fallbackText);
test(fallbackModels.length === 1 && fallbackModels[0].name === 'Real' && fallbackModels[0].sourceLine_ === 1,
  'SyntaxError fallback: a commented-out call is not a model, and Real keeps line 1'
  + ' (got ' + fallbackModels.map(function(m) { return m.name + '@' + m.sourceLine_; }).join(',') + ')');

var fallbackDiags = diagHandler.handle(fallbackText, 'file:///boundary/fallback.js')
  .filter(function(d) { return d.message.indexOf('does not exist') !== -1; });
test(fallbackDiags.length === 1 && fallbackDiags[0].message.indexOf('nonExistent') !== -1
  && fallbackDiags[0].message.indexOf('real.Real') !== -1,
  'SyntaxError fallback: one diagnostic, naming the real class'
  + ' (got ' + fallbackDiags.map(function(d) { return d.message; }).join(' / ') + ')');
test(fallbackDiags.every(function(d) { return d.message.indexOf('Phantom') === -1; }),
  'SyntaxError fallback: no diagnostic names a class that only exists in a comment');

// A model's start offset is the start of its CALL, not of its line. One space
// of indentation used to make the model match as its own next model, leaving
// its text as the indentation and every expression in it unchecked.
var indentBody = [
  "foam.CLASS({",
  "  package: 'ind',",
  "  name: 'Indented',",
  "  properties: [",
  "    { class: 'String', name: 'title' },",
  "    { name: 'bad', expression: function(nonExistent) { return 1; } }",
  "  ]",
  "})"
].join('\n');

[ 1, 2, 4 ].forEach(function(pad) {
  var indented = new Array(pad + 1).join(' ') + indentBody;
  var flagged = diagHandler.handle(indented, 'file:///boundary/indent' + pad + '.js')
    .filter(function(d) { return d.message.indexOf('nonExistent') !== -1; });
  test(flagged.length > 0,
    'Indented model: expressions are still checked with the call at column ' + pad);
});

// A foam.RELATIONSHIP's sourceProperty / targetProperty is installed on the
// source / target model, so its expression arguments name that model's
// properties, not the relationship's (#10).
function relDiagSrc(target, view) {
  return "foam.RELATIONSHIP({\n" +
    "  sourceModel: 'foam.core.auth.Group',\n" +
    "  targetModel: '" + target + "',\n" +
    "  forwardName: 'users',\n" +
    "  inverseName: 'group',\n" +
    "  targetProperty: {\n" +
    "    view: { class: '" + view + "' },\n" +
    "    expression: function(firstName, noSuchUserProp) { return firstName; }\n" +
    "  }\n" +
    "});\n";
}
var relDiags = diagHandler.handle(relDiagSrc('foam.core.auth.User', 'foam.u2.view.ReferenceView'),
  'file:///rel/DiagRel.js');
var relMissing = relDiags.filter(function(d) { return d.message.indexOf('does not exist') !== -1; });
test(relMissing.length === 1 && relMissing[0].message ===
  "Property 'noSuchUserProp' does not exist on foam.core.auth.User",
  'Relationship targetProperty: expression args are checked against the target model');
var relUnknownHost = diagHandler.handle(relDiagSrc('foam.parse.lsp.test.NoSuchTarget', 'foam.u2.view.ReferenceView'),
  'file:///rel/DiagRelUnknown.js');
test(! relUnknownHost.some(function(d) { return d.message.indexOf('does not exist') !== -1; }),
  'Relationship targetProperty: an unregistered target model leaves expression args unchecked');
var relBadView = diagHandler.handle(relDiagSrc('foam.core.auth.User', 'foam.u2.view.NoSuchRelView'),
  'file:///rel/DiagRelView.js');
test(relBadView.some(function(d) { return d.message === "Unknown class: 'foam.u2.view.NoSuchRelView'"; }),
  'Relationship targetProperty: an unknown view class is flagged as in a property');

// === POM COMPLETIONS ===



// === MODELED TYPES ===
section('CompletionItem and Diagnostic models');

var CI = foam.parse.lsp.CompletionItem;
var item = CI.create({
  label: 'foo', kind: CI.KIND_CLASS, detail: 'a class',
  filterText: 'foo', sortText: '!foo'
});
var itemLSP = item.toLSP();
test(itemLSP.label === 'foo', 'CompletionItem.toLSP preserves label');
test(itemLSP.kind === 7, 'CompletionItem.toLSP uses class kind 7');
test(itemLSP['class'] === undefined, 'CompletionItem.toLSP strips FOAM class marker');
test(itemLSP.insertText === undefined, 'CompletionItem.toLSP omits unset optional fields');

var D = foam.parse.lsp.Diagnostic;
var diag = D.create({
  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 5 } },
  severity: D.WARNING,
  message: 'test',
  code: 'TEST-1',
  fix: { title: 'Fix it', edit: {} }
});
var diagLSP = diag.toLSP();
test(diagLSP.message === 'test', 'Diagnostic.toLSP preserves message');
test(diagLSP.severity === 2, 'Diagnostic.toLSP uses WARNING=2');
test(diagLSP.source === 'foam-lsp', 'Diagnostic.toLSP default source');
test(diagLSP.fix === undefined, 'Diagnostic.toLSP strips fix (code-action metadata)');
test(diagLSP['class'] === undefined, 'Diagnostic.toLSP strips FOAM class marker');

// === POM GRAMMAR CONTEXT ===


// === RAW COLOR MESSAGE + REPLACEMENT LOGIC ===
section('Raw color diagnostic — message + code-action replacement');

var diagHandler2 = foam.parse.lsp.handlers.DiagnosticsHandler.create({
  index: index,
  cssTokenResolver: cssTokenResolver
});

// Pick a ColorToken whose resolved value is a hex (so we can construct a
// source file that uses exactly that color and expect a matching-token msg).
var ctNames = cssTokenResolver.getAllTokenNames();
var hitToken = null, hitHex = null;
for ( var i = 0 ; i < ctNames.length ; i++ ) {
  var info = cssTokenResolver.getTokenInfo(ctNames[i]);
  if ( ! info || info.type !== 'ColorToken' ) continue;
  var v = cssTokenResolver.resolveTokenValue(ctNames[i]);
  if ( v && /^#[0-9a-fA-F]{6}$/.test(v) ) { hitToken = ctNames[i]; hitHex = v; break; }
}

if ( hitToken ) {
  var hitSrc = "foam.CLASS({\n  package: 'test',\n  name: 'HitColor',\n" +
               "  css: `\n    ^ { color: " + hitHex + "; }\n  `\n})";
  var hitDiags = diagHandler2.handle(hitSrc);
  var withMatch = hitDiags.filter(function(d) {
    return /raw color/i.test(d.message) && d.message.indexOf(hitHex) !== -1;
  });
  test(withMatch.length === 1, 'Raw color with matching token: diagnostic present');
  test(withMatch[0].message.indexOf("'$" + hitToken + "'") !== -1,
    'Matching token name appears in diagnostic message (not generic $primary400)');
}

// Raw color with NO matching token — different phrasing, no false recommendation
var missSrc = "foam.CLASS({\n  package: 'test',\n  name: 'MissColor',\n" +
              "  css: `\n    ^ { color: #deadbe; }\n  `\n})";
var missDiags = diagHandler2.handle(missSrc);
var missing = missDiags.filter(function(d) { return /raw color/i.test(d.message); });
test(missing.length === 1, 'Raw color without matching token: diagnostic present');
test(missing[0].message.indexOf('no matching') !== -1,
  'No-match message explicitly states there is no matching token');
test(missing[0].message.indexOf('$primary400') === -1,
  'No-match message does NOT include a misleading example token');

// === HOVER ON ^selector IN CSS BLOCK ===

// NOTE: declarative property/action `label:` strings are intentionally NOT flagged.
// They are auto-extracted + translated by foam/i18n/scripts.jrl (keyed by the
// property/action name, with the authored string as the default), so they are
// already i18n-ready. Only imperative render text (.add('...'), below) is invisible
// to that extraction and needs an explicit messages: entry.

// === i18n in-body .add() WARNING tests (Step 2) ===
section('DiagnosticsHandler i18n add() strings');

function addStrDiags(src) {
  return diagHandler.handle(src).filter(function(d) {
    return d.code === 'i18n-hardcoded-display-string';
  });
}

// .add('prose') in a method → one WARNING (severity 2)
var addProse = "foam.CLASS({\n  package:'test', name:'AP',\n  methods:[ function render(){ this.add('Upload Complete'); } ]\n})";
var apd = addStrDiags(addProse);
test(apd.length === 1, 'Hardcoded .add() string flagged once');
test(apd.length === 1 && apd[0].severity === 2, '.add() string diagnostic is WARNING severity (2)');

// .add(dynamic expression) → zero
var addDyn = "foam.CLASS({\n  package:'test', name:'AD',\n  methods:[ function render(){ this.add(this.data.name); } ]\n})";
test(addStrDiags(addDyn).length === 0, '.add(dynamic expression) not flagged');

// .addClass('container') → zero (not .add()
var addClass = "foam.CLASS({\n  package:'test', name:'AC',\n  methods:[ function render(){ this.addClass('container'); } ]\n})";
test(addStrDiags(addClass).length === 0, '.addClass() not flagged');

// .start('span').add('Hello World') → one (only the .add text; .start tag ignored)
var chained = "foam.CLASS({\n  package:'test', name:'CH',\n  methods:[ function render(){ this.start('span').add('Hello World').end(); } ]\n})";
test(addStrDiags(chained).length === 1, "chained .start('span').add('Hello World') flags only the add() text");

// template literal with interpolation → zero (dynamic)
var interp = "foam.CLASS({\n  package:'test', name:'IN',\n  methods:[ function render(){ this.add(`Total ${this.n}`); } ]\n})";
test(addStrDiags(interp).length === 0, '.add(`...${}...`) interpolated not flagged');

// all-caps code → zero
var addCode = "foam.CLASS({\n  package:'test', name:'ACd',\n  methods:[ function render(){ this.add('OK'); } ]\n})";
test(addStrDiags(addCode).length === 0, ".add('OK') all-caps not flagged");

// Real offender file: SmartUploadView has many in-body .add('...') strings
var supPath = 'src/com/paytic/flow/fileupload/SmartUploadView.js';
if ( fs.existsSync(supPath) ) {
  var supText = fs.readFileSync(supPath, 'utf8');
  var supDiags = diagHandler.handle(supText).filter(function(d) {
    return d.code === 'i18n-hardcoded-display-string';
  });
  test(supDiags.length >= 3, 'SmartUploadView.js produces multiple i18n-hardcoded-display-string WARNINGs');
} else {
  test(true, 'SmartUploadView.js not present — real-file smoke skipped');
}

// === issue #5135: literals inside conditional/concatenated .add() args ===
section('DiagnosticsHandler i18n add() conditional args (issue #5135)');

// Single-line ternary — both arms flagged
var ternSrc = "foam.CLASS({\n  package:'test', name:'TN',\n  methods:[ function render(items){\n" +
  "    this.add(items.length === 0 ? 'No matching items found.' : 'Refundable items found (' + items.length + ')');\n" +
  "  } ]\n})";
var ternDiags = addStrDiags(ternSrc);
test(ternDiags.length === 2, '#5135: both ternary arm literals flagged (got ' + ternDiags.length + ')');
test(ternDiags.some(function(d){ return d.message.indexOf('No matching items found.') !== -1; }) &&
     ternDiags.some(function(d){ return d.message.indexOf('Refundable items found (') !== -1; }),
  '#5135: diagnostics name both arm strings');

// Multi-line ternary — same result
var ternMultiSrc = "foam.CLASS({\n  package:'test', name:'TM',\n  methods:[ function render(items){\n" +
  "    this.add(items.length === 0\n" +
  "      ? 'No matching items found.'\n" +
  "      : 'Refundable items found (' + items.length + ')');\n" +
  "  } ]\n})";
test(addStrDiags(ternMultiSrc).length === 2, '#5135: multi-line ternary arms flagged');

// Concatenation — prose pieces flagged
var concatSrc = "foam.CLASS({\n  package:'test', name:'CC',\n  methods:[ function render(n){\n" +
  "    this.add('Found ' + n + ' items');\n  } ]\n})";
test(addStrDiags(concatSrc).length === 2, '#5135: both prose pieces of a concatenation flagged');

// Literals in NESTED calls/objects stay exempt — .create({label}) and .translate()
var nestedSrc = "foam.CLASS({\n  package:'test', name:'NS',\n  methods:[ function render(){\n" +
  "    this.add(this.Foo.create({ label: 'Nested Label Text' }));\n" +
  "    this.add(this.translate('some.key', 'Default Prose Text'));\n  } ]\n})";
test(addStrDiags(nestedSrc).length === 0, '#5135: literals nested in create()/translate() args NOT flagged');

// Interpolated template arm stays exempt; plain arm still flagged
var ternInterpSrc = "foam.CLASS({\n  package:'test', name:'TI',\n  methods:[ function render(n){\n" +
  "    this.add(n === 0 ? 'Nothing here' : `Total ${n}`);\n  } ]\n})";
var tiDiags = addStrDiags(ternInterpSrc);
test(tiDiags.length === 1 && tiDiags[0].message.indexOf('Nothing here') !== -1,
  '#5135: interpolated arm skipped, plain arm flagged');

// i18n-ignore still works per line inside a multi-line ternary
var ternIgnoreSrc = "foam.CLASS({\n  package:'test', name:'TG',\n  methods:[ function render(items){\n" +
  "    this.add(items.length === 0\n" +
  "      ? 'No matching items found.' // i18n-ignore\n" +
  "      : 'Refundable items found');\n  } ]\n})";
var tgDiags = addStrDiags(ternIgnoreSrc);
test(tgDiags.length === 1 && tgDiags[0].message.indexOf('Refundable items found') !== -1,
  '#5135: per-line i18n-ignore suppresses only its own arm');

// === Step 3: noise control ===
section('DiagnosticsHandler i18n noise control');

function anyI18nDiags(src, uri) {
  return diagHandler.handle(src, uri).filter(function(d) {
    return d.code === 'i18n-hardcoded-display-string';
  });
}

// CSS-ish values passed to .add() → not flagged (allowlist)
var cssUnit = "foam.CLASS({\n  package:'test', name:'CU',\n  methods:[ function render(){ this.add('10px'); this.add('100%'); this.add('#fff'); } ]\n})";
test(anyI18nDiags(cssUnit).length === 0, 'CSS units / hex values not flagged');

// Inline // i18n-ignore on the same line suppresses
var ignored = "foam.CLASS({\n  package:'test', name:'IG',\n  methods:[ function render(){ this.add('Real Text'); // i18n-ignore\n } ]\n})";
test(anyI18nDiags(ignored).length === 0, 'Inline // i18n-ignore suppresses the diagnostic');

// Same string WITHOUT the comment is still flagged (control)
var notIgnored = "foam.CLASS({\n  package:'test', name:'NIG',\n  methods:[ function render(){ this.add('Real Text'); } ]\n})";
test(anyI18nDiags(notIgnored).length === 1, 'Without i18n-ignore the string is still flagged');

// Test/demo files are exempt (by uri)
var exSrc = "foam.CLASS({\n  package:'test', name:'EX',\n  methods:[ function render(){ this.add('First Name'); } ]\n})";
test(anyI18nDiags(exSrc, 'file:///app/src/foo/FooTest.js').length === 0, 'Test file (uri) is exempt');
test(anyI18nDiags(exSrc, 'file:///app/src/foo/demos/Foo.js').length === 0, 'Demos file (uri) is exempt');
test(anyI18nDiags(exSrc, 'file:///app/src/foo/demo/Foo.js').length === 0,
  'Singular demo/ dir is exempt too (was a gap: demos matched, demo did not)');
test(anyI18nDiags(exSrc, 'file:///app/src/foo/Foo.js').length === 1, 'Non-test file still flagged (control)');

// === Step 5: WorkspaceAnalyzer groups i18n diagnostics by code ===
section('WorkspaceAnalyzer i18n grouping');
var wsa = foam.parse.lsp.handlers.WorkspaceAnalyzer.create({ index: index });
var p1 = wsa.patternFor({ code: 'i18n-hardcoded-display-string', message: 'Hardcoded display string "Upload Complete" — define it as a messages: entry.' });
var p2 = wsa.patternFor({ code: 'i18n-hardcoded-display-string', message: 'Hardcoded display string "Processing..." — define it as a messages: entry.' });
test(p1 === p2, 'Two different hardcoded strings collapse to one pattern (grouped by code)');
test(p1 === 'i18n-hardcoded-display-string', 'i18n pattern key is the diagnostic code');
var pu = wsa.patternFor({ message: "Unknown class in requires: 'foam.core.auth.User'" });
test(pu.indexOf('*') !== -1, 'Non-coded diagnostics still grouped by generalizeMessage (wildcarded)');

// === Regression: re-find must anchor to .add(, not match a same-text messages entry ===
section('DiagnosticsHandler i18n re-find precision');

// A messages entry and an .add() call share the exact same text. The WARNING must
// point at the .add( occurrence, NOT the (correct) messages entry above it — which
// is the case once "extract to messages" has already run on an identical string.
var dupSrc = "foam.CLASS({\n  package:'t', name:'DUP',\n" +
  "  messages:[ { name:'FORGOT_PASSWORD', message:'Forgot password?' } ],\n" +
  "  methods:[ function render(){ this.add('Forgot password?'); } ]\n})";
var dd = diagHandler.handle(dupSrc).filter(function(d){ return d.code === 'i18n-hardcoded-display-string'; });
test(dd.length === 1, 're-find: exactly one WARNING when text duplicates a messages entry');
var dOff = dd.length === 1 ? analyzer.positionToOffset(dupSrc, dd[0].range.start) : -1;
var addInner = dupSrc.indexOf("this.add('Forgot password?')") + "this.add('".length;
test(dOff === addInner, 're-find: WARNING lands on the .add() argument, not the messages entry');

// === Comments + multi-class scoping (review P2/P3) ===
section('DiagnosticsHandler i18n comments + multi-class');

// P2: commented-out .add() must NOT be flagged (line comment)
var lineCommented = "foam.CLASS({\n  package:'t', name:'CM',\n  methods:[ function render(){\n    // this.add('Commented Out Text');\n    this.add('Live Text');\n  } ]\n})";
var cmd = addStrDiags(lineCommented);
test(cmd.length === 1, 'P2: line-commented .add() not flagged; live one is');
test(cmd.length === 1 && cmd[0].message.indexOf('Live Text') !== -1, 'P2: only the live .add() string is flagged');

// P2: block-commented .add() must NOT be flagged
var blockCommented = "foam.CLASS({\n  package:'t', name:'BC',\n  methods:[ function render(){ /* this.add('Block Comment Text'); */ this.add('Real One'); } ]\n})";
var bcd = addStrDiags(blockCommented);
test(bcd.length === 1 && bcd[0].message.indexOf('Real One') !== -1, 'P2: block-commented .add() not flagged');

// P2: // inside a string is NOT treated as a comment
var urlish = "foam.CLASS({\n  package:'t', name:'URL',\n  methods:[ function render(){ this.add('Visit Our Site'); } ]\n})";
test(addStrDiags(urlish).length === 1, 'P2: control — non-commented .add() still flagged');

// P3: earlier class's i18n-ignore must NOT suppress a later class's identical string
var multiIgnore = "foam.CLASS({ package:'t', name:'A', methods:[ function render(){ this.add('Shared Phrase'); // i18n-ignore\n } ] })\n" +
  "foam.CLASS({ package:'t', name:'B', methods:[ function render(){ this.add('Shared Phrase'); } ] })";
var mid = addStrDiags(multiIgnore);
test(mid.length === 1, 'P3: ignored earlier occurrence does not suppress the later one');
test(mid.length === 1 && analyzer.positionToOffset(multiIgnore, mid[0].range.start) > multiIgnore.indexOf("name:'B'"), 'P3: surviving WARNING is the later (class B) occurrence');

// P3: same string in two classes (neither ignored) → flagged in BOTH, at distinct offsets
var multiBoth = "foam.CLASS({ package:'t', name:'A', methods:[ function render(){ this.add('Save Now'); } ] })\n" +
  "foam.CLASS({ package:'t', name:'B', methods:[ function render(){ this.add('Save Now'); } ] })";
var mbd = addStrDiags(multiBoth);
test(mbd.length === 2, 'P3: same string in two classes flagged in both');
test(mbd.length === 2 && analyzer.positionToOffset(multiBoth, mbd[0].range.start) !== analyzer.positionToOffset(multiBoth, mbd[1].range.start), 'P3: the two WARNINGs are at distinct offsets');

// === Non-UI .add() must not be flagged (collection adds + Java blocks) ===
section('DiagnosticsHandler i18n non-UI adds');

// JS collection/permission add with a dotted key → not display text
var permSrc = "foam.CLASS({\n  package:'t', name:'Perm',\n  methods:[ function init(){ this.permSet.add('superuser.enable'); } ]\n})";
test(addStrDiags(permSrc).length === 0, 'dotted key add(superuser.enable) not flagged');

// .add(...) inside a javaCode string block → not real JS render text
var javaSrc = "foam.CLASS({\n  package:'t', name:'JavaUser',\n  methods:[ { name:'foo', javaCode: 'list.add(\"Metric Type\");' } ]\n})";
test(addStrDiags(javaSrc).length === 0, '.add() inside a javaCode string not flagged');

// .add(...) inside a backtick template (e.g. embedded code) → not flagged
var tmplSrc = "foam.CLASS({\n  package:'t', name:'Tmpl',\n  properties:[ { name:'doc', value: `set.add('Some Backtick Text');` } ]\n})";
test(addStrDiags(tmplSrc).length === 0, '.add() inside a backtick string not flagged');

// Controls: real u2 display text still flagged, incl. ellipsis (dots but no identifier)
test(addStrDiags("foam.CLASS({ package:'t', name:'U2a', methods:[ function render(){ this.add('Upload Complete'); } ] })").length === 1, 'control: real .add() display string still flagged');
test(addStrDiags("foam.CLASS({ package:'t', name:'U2b', methods:[ function render(){ this.add('Processing...'); } ] })").length === 1, "control: ellipsis 'Processing...' still flagged");

// === Step 4: extract-to-message code action edit ===
section('DiagnosticsHandler i18n extract edit');

// New messages array path
var noMsgSrc = "foam.CLASS({\n  package:'test', name:'EX1',\n  methods:[ function render(){ this.add('Upload Complete'); } ]\n})";
var e1 = i18nHandler.buildAddExtractEdit(noMsgSrc, 'Upload Complete', 'file:///x.js');
test(!! e1, 'buildAddExtractEdit returns an edit for a single-class file');
var edits1 = e1 && e1.changes['file:///x.js'];
test(!!edits1 && edits1.length === 2, 'edit has two text edits (insert message + rewrite usage)');
test(!!edits1 && edits1.some(function(t){ return t.newText === 'this.UPLOAD_COMPLETE_MSG'; }), 'usage rewritten to this.UPLOAD_COMPLETE_MSG');
test(!!edits1 && edits1.some(function(t){ return t.newText.indexOf("name: 'UPLOAD_COMPLETE_MSG'") !== -1 && t.newText.indexOf("message: 'Upload Complete'") !== -1; }), 'inserts a messages entry with _MSG-suffixed name + original text');
test(!!edits1 && edits1.some(function(t){ return t.newText.indexOf('messages: [') !== -1; }), 'creates a new messages: array when none exists');

// Existing messages array path — entry inserted, no new messages: key
var withMsgSrc = "foam.CLASS({\n  package:'test', name:'EX2',\n  messages:[ { name:'FOO', message:'Foo' } ],\n  methods:[ function render(){ this.add('Upload Complete'); } ]\n})";
var e2 = i18nHandler.buildAddExtractEdit(withMsgSrc, 'Upload Complete', 'file:///y.js');
var edits2 = e2 && e2.changes['file:///y.js'];
test(!!edits2 && edits2.length === 2, 'existing-array path also produces two edits');
test(!!edits2 && edits2.every(function(t){ return t.newText.indexOf('messages:') === -1; }), 'does not inject a second messages: key when one exists');

// Multi-class file → null (avoid inserting into the wrong class)
var multiSrc = "foam.CLASS({ package:'test', name:'A' })\nfoam.CLASS({ package:'test', name:'B', methods:[ function render(){ this.add('Upload Complete'); } ] })";
test(i18nHandler.buildAddExtractEdit(multiSrc, 'Upload Complete', 'file:///z.js') === null, 'multi-class file returns null (no autofix)');

// Nested/inner class → ambiguous insertion scope → null (no autofix)
var nestedClassesSrc = "foam.CLASS({\n  package:'t', name:'Outer',\n  classes:[ { name:'Inner', messages:[ { name:'X', message:'x' } ], properties:[ { name:'y' } ] } ],\n  methods:[ function render(){ this.add('Outer Text'); } ]\n})";
test(i18nHandler.buildAddExtractEdit(nestedClassesSrc, 'Outer Text', 'file:///n.js') === null, 'inner classes: present → ambiguous → no autofix');
var twoPropSrc = "foam.CLASS({\n  package:'t', name:'TwoProp',\n  properties:[ { name:'a' } ],\n  sections:[ { name:'s' } ],\n  methods:[ function render(){ this.add('Some Text'); var v = { properties:[ {name:'b'} ] }; } ]\n})";
test(i18nHandler.buildAddExtractEdit(twoPropSrc, 'Some Text', 'file:///2p.js') === null, 'multiple properties: blocks → ambiguous → no autofix');

// Insertion placement: messages lands right before properties:, after header keys
function msgInsertOffset(edit, uri, src) {
  var t = edit.changes[uri].filter(function(e){ return e.newText.indexOf("name: 'UPLOAD_COMPLETE_MSG'") !== -1; })[0];
  return analyzer.positionToOffset(src, t.range.start);
}
var srcHP = "foam.CLASS({\n  package:'p',\n  name:'HP',\n  requires:['a.B'],\n  properties:[ { name:'x' } ],\n  methods:[ function render(){ this.add('Upload Complete'); } ]\n})";
var eHP = i18nHandler.buildAddExtractEdit(srcHP, 'Upload Complete', 'file:///hp.js');
var offHP = msgInsertOffset(eHP, 'file:///hp.js', srcHP);
test(offHP > srcHP.indexOf("requires:"), 'new messages inserted AFTER header keys (requires)');
test(offHP <= srcHP.indexOf('properties:'), 'new messages inserted right BEFORE properties:');

// No properties: inserted after the last header key, before methods
var srcNP = "foam.CLASS({\n  package:'p',\n  name:'NP',\n  requires:['a.B'],\n  methods:[ function render(){ this.add('Upload Complete'); } ]\n})";
var eNP = i18nHandler.buildAddExtractEdit(srcNP, 'Upload Complete', 'file:///np.js');
var offNP = msgInsertOffset(eNP, 'file:///np.js', srcNP);
test(offNP > srcNP.indexOf("requires:['a.B']") , 'no-properties: messages inserted after requires array');
test(offNP < srcNP.indexOf('methods:'), 'no-properties: messages inserted before methods:');

// P3: extract must edit the occurrence at the diagnostic range, not the first match
var twiceSrc = "foam.CLASS({\n  package:'t', name:'TWICE',\n  methods:[ function render(){ this.add('Repeat Me'); this.add('Repeat Me'); } ]\n})";
var firstIdx2 = twiceSrc.indexOf("this.add('Repeat Me')");
var secondIdx2 = twiceSrc.indexOf("this.add('Repeat Me')", firstIdx2 + 1);
var secondInner = secondIdx2 + "this.add('".length;
var secondRange = {
  start: analyzer.offsetToPosition(twiceSrc, secondInner),
  end:   analyzer.offsetToPosition(twiceSrc, secondInner + 'Repeat Me'.length)
};
var eTwice = i18nHandler.buildAddExtractEdit(twiceSrc, 'Repeat Me', 'file:///tw.js', secondRange);
var rwTwice = eTwice && eTwice.changes['file:///tw.js'].filter(function(t){ return t.newText === 'this.REPEAT_ME_MSG'; })[0];
var rwOff = rwTwice ? analyzer.positionToOffset(twiceSrc, rwTwice.range.start) : -1;
test(rwOff === secondInner - 1, 'P3: extract rewrites the occurrence at the diagnostic range (the 2nd), not the 1st');

// === _MSG suffix + axiom-collision uniqueness ===
section('DiagnosticsHandler i18n message-name uniqueness');

// A 'fileName' property installs a FILE_NAME constant; extracting the label
// 'File Name' must NOT reuse FILE_NAME — the _MSG suffix keeps them apart.
var collideSrc = "foam.CLASS({\n  package:'t', name:'TextSaveView',\n  properties:[ { name:'fileName' } ],\n  methods:[ function render(){ this.add('File Name'); } ]\n})";
var eCollide = i18nHandler.buildAddExtractEdit(collideSrc, 'File Name', 'file:///c.js');
var editsC = eCollide && eCollide.changes['file:///c.js'];
test(!!editsC && editsC.some(function(t){ return t.newText === 'this.FILE_NAME_MSG'; }), 'property constant FILE_NAME does not block the _MSG name; usage -> this.FILE_NAME_MSG');
test(!!editsC && editsC.every(function(t){ return t.newText.indexOf("name: 'FILE_NAME'") === -1 || t.newText.indexOf("name: 'FILE_NAME_MSG'") !== -1; }), 'extracted message is named FILE_NAME_MSG, not FILE_NAME');

// An existing FOO_MSG message forces a numeric suffix on a second 'Foo'.
var dupMsgSrc = "foam.CLASS({\n  package:'t', name:'DUP',\n  messages:[ { name:'FOO_MSG', message:'x' } ],\n  methods:[ function render(){ this.add('Foo'); } ]\n})";
var eDup = i18nHandler.buildAddExtractEdit(dupMsgSrc, 'Foo', 'file:///d.js');
var editsD = eDup && eDup.changes['file:///d.js'];
test(!!editsD && editsD.some(function(t){ return t.newText === 'this.FOO_MSG2'; }), 'taken FOO_MSG -> numeric suffix FOO_MSG2');

// === P2: WorkspaceAnalyzer threads the file URI (test/demo exemption) ===
section('WorkspaceAnalyzer i18n URI exemption');
var os = require('os');
var tmpWs     = fs.mkdtempSync(path.join(os.tmpdir(), 'flsp-exempt-'));
var tmpExempt = path.join(tmpWs, 'WidgetTest.js');
var tmpReal   = path.join(tmpWs, 'Widget.js');
fs.writeFileSync(tmpExempt, "foam.CLASS({ package:'t', name:'WidgetTest', methods:[ function render(){ this.add('Should Be Exempt'); } ] })");
fs.writeFileSync(tmpReal,   "foam.CLASS({ package:'t', name:'Widget', methods:[ function render(){ this.add('Should Be Flagged'); } ] })");
function i18nOf(arr){ return (arr || []).filter(function(d){ return d.code === 'i18n-hardcoded-display-string'; }); }
test(i18nOf(wsa.analyzeSingleFile(tmpExempt)).length === 0, 'P2: analyzeSingleFile exempts *Test.js by URI');
test(i18nOf(wsa.analyzeSingleFile(tmpReal)).length === 1, 'P2: analyzeSingleFile flags a non-exempt file (control)');
test(i18nOf(wsa.analyzeFiles([tmpExempt]).fileResults['file://' + tmpExempt]).length === 0, 'P2: analyzeFiles exempts *Test.js by URI');
fs.rmSync(tmpWs, { recursive: true, force: true });

// === Review round 4: insertion scope, escaping, string-literal scanning ===
section('DiagnosticsHandler i18n extract edit — robustness');

// F1: no properties:, but a method body has a line-start `name:` object literal.
// The messages: block must NOT be inserted inside the method/object.
var bodyObjSrc = "foam.CLASS({\n  package:'p',\n  name:'BodyObj',\n  methods:[\n    function render(){\n      var cfg = {\n        name: 'inner'\n      };\n      this.add('Body Object Text');\n    }\n  ]\n})";
var eBO = i18nHandler.buildAddExtractEdit(bodyObjSrc, 'Body Object Text', 'file:///bo.js');
var msgEditBO = eBO && eBO.changes['file:///bo.js'].filter(function(t){ return t.newText.indexOf("name: 'BODY_OBJECT_TEXT_MSG'") !== -1; })[0];
var insBO = msgEditBO ? analyzer.positionToOffset(bodyObjSrc, msgEditBO.range.start) : -1;
test(insBO !== -1 && insBO < bodyObjSrc.indexOf('methods:'), 'F1: messages inserted before methods:, not inside the body object');

// F2: an escaped apostrophe must produce a valid message: literal (no double-escaping).
var aposSrc = "foam.CLASS({\n  package:'p', name:'Apos',\n  methods:[ function render(){ this.add('Don\\'t save'); } ]\n})";
var eA = i18nHandler.buildAddExtractEdit(aposSrc, "Don\\'t save", 'file:///a.js');
var msgEditA = eA && eA.changes['file:///a.js'].filter(function(t){ return t.newText.indexOf("name: 'DON_T_SAVE_MSG'") !== -1; })[0];
test(!!msgEditA, 'F2: message entry generated for a string with an escaped apostrophe');
test(!!msgEditA && msgEditA.newText.indexOf("message: 'Don\\'t save'") !== -1, 'F2: message: literal preserves the original valid escaping');
test(!!msgEditA && msgEditA.newText.indexOf("Don\\\\'t") === -1, 'F2: no double-backslash escaping');

// F3 (already fixed last round): .add() inside a string literal must not be flagged.
var docStrSrc = "foam.CLASS({\n  package:'p', name:'Doc',\n  properties:[ { name:'x', documentation: \"see this.add('Upload Complete') in render\" } ],\n  methods:[ function render(){} ]\n})";
test(addStrDiags(docStrSrc).length === 0, 'F3: .add() inside a documentation string literal is not flagged');

// === Review round 5: single-word collection adds + double-quote literals ===
section('DiagnosticsHandler i18n round 5');

// P2: a Set/collection .add() (receiver paired with new Set + .delete) is not display text
var collSrc = "foam.CLASS({\n  package:'t', name:'Coll',\n  methods:[ { name:'ps', code: function(){ const set = new Set(); set.add('scheduled'); set.delete('scheduled'); } } ]\n})";
test(addStrDiags(collSrc).length === 0, "collection set.add('scheduled') (new Set + delete) not flagged");
// control: a capitalized single word is display text → still flagged
test(addStrDiags("foam.CLASS({ package:'t', name:'C2', methods:[ function render(){ this.add('Welcome'); } ] })").length === 1, 'control: capitalized single word still flagged');
// control: a multi-word lowercase phrase is still display text → flagged
test(addStrDiags("foam.CLASS({ package:'t', name:'C3', methods:[ function render(){ this.add('please wait'); } ] })").length === 1, 'control: multi-word lowercase phrase still flagged');

// Medium: a display string containing double quotes must extract without corruption.
var dqSrc = "foam.CLASS({\n  package:'t', name:'DQ',\n  methods:[ function render(){ this.add('Say \"Hi\"'); } ]\n})";
var dqDiags = diagHandler.handle(dqSrc).filter(function(d){ return d.code === 'i18n-hardcoded-display-string'; });
test(dqDiags.length === 1, 'double-quote-containing display string flagged once');
// Simulate the server passing a message-truncated text ('Say ') BUT the real diag range.
var eDQ = dqDiags.length === 1 ? i18nHandler.buildAddExtractEdit(dqSrc, 'Say ', 'file:///dq.js', dqDiags[0].range) : null;
var rwDQ = eDQ && eDQ.changes['file:///dq.js'].filter(function(t){ return t.newText.indexOf('this.') === 0; })[0];
var rwStr = rwDQ ? dqSrc.substring(analyzer.positionToOffset(dqSrc, rwDQ.range.start), analyzer.positionToOffset(dqSrc, rwDQ.range.end)) : '';
test(rwStr === "'Say \"Hi\"'", 'Medium: rewrite span covers the full literal incl. embedded double quotes');
var msgDQ = eDQ && eDQ.changes['file:///dq.js'].filter(function(t){ return t.newText.indexOf('message:') !== -1; })[0];
test(!!msgDQ && msgDQ.newText.indexOf("message: 'Say \"Hi\"'") !== -1, 'Medium: message entry uses the full source literal');

// === Review round 6: lowercase display copy must NOT be suppressed ===
section('DiagnosticsHandler i18n round 6');

// Real cases: chained .add() of lowercase UI copy (from:, to:, type) — must be flagged.
var lcChain = "foam.CLASS({\n  package:'t', name:'LC',\n  methods:[ function render(){ return this.E().start('strong').add('from:').end().start('td').add('type').end(); } ]\n})";
test(addStrDiags(lcChain).length === 2, "lowercase chained display copy ('from:', 'type') is flagged");

// Lowercase display on this.add (view receiver) — still flagged.
test(addStrDiags("foam.CLASS({ package:'t', name:'LC2', methods:[ function render(){ this.add('please'); } ] })").length === 1, "lowercase display on this.add('please') flagged");

// Lowercase add on an element var receiver (not a collection) — flagged.
test(addStrDiags("foam.CLASS({ package:'t', name:'LC3', methods:[ function render(){ var row = this.E(); row.add('total'); } ] })").length === 1, "lowercase .add('total') on an element var flagged");

section('Diagnostics — instantiation enum / primitive values (F3)');
var badSrc = "foam.CLASS({\n  requires: ['foam.core.app.Health'],\n  methods: [ function f() {\n" +
  "    this.Health.create({ status: 'BOGUS', port: 'abc', appName: 'ok' });\n  } ]\n})";
var badMsgs = diagHandler.handle(badSrc, '').map(function(d) { return d.message || ''; });
function has(arr, sub) { return arr.some(function(m) { return m.indexOf(sub) !== -1; }); }
test(has(badMsgs, "not a valid foam.core.app.HealthStatus"), 'bad enum value is flagged');
test(has(badMsgs, "expects a numeric"), 'string assigned to Int port is flagged');

var okSrc = "foam.CLASS({\n  requires: ['foam.core.app.Health'],\n  methods: [ function f() {\n" +
  "    this.Health.create({ status: 'UP', appName: 'svc' });\n  } ]\n})";
var okMsgs = diagHandler.handle(okSrc, '').map(function(d) { return d.message || ''; });
test(! has(okMsgs, 'HealthStatus'), 'valid enum value is not flagged');

var exprSrc = "foam.CLASS({\n  requires: ['foam.core.app.Health'],\n  methods: [ function f() {\n" +
  "    this.Health.create({ status: this.x, port: someVar });\n  } ]\n})";
var exprMsgs = diagHandler.handle(exprSrc, '').map(function(d) { return d.message || ''; });
test(! has(exprMsgs, 'HealthStatus') && ! has(exprMsgs, 'numeric'),
  'expression values are not flagged (literals only)');

// === i18n detection mechanics — characterization for the .add() finder ===
// These lock the CURRENT (regex) finding behavior so a future grammar-based
// rewrite (Approach A) that swaps the finder must reproduce it exactly. They
// pin the mechanics the existing semantic tests don't: range precision, the
// whitespace contract, look-alike method names, nested-body descent, quote
// flavors. Any drift here fails loudly.
section('DiagnosticsHandler i18n detection mechanics');

// 1. Range precision — the diagnostic range covers the inner content only,
//    bounded by (not including) the quote characters.
var rpSrc = "foam.CLASS({ package:'t', name:'RP', methods:[ function render(){ this.add('Upload Complete'); } ] })";
var rp = diagHandler.handle(rpSrc).filter(function(d){ return d.code === 'i18n-hardcoded-display-string'; });
test(rp.length === 1, 'range: exactly one diagnostic');
var rpS = rp.length === 1 ? analyzer.positionToOffset(rpSrc, rp[0].range.start) : -1;
var rpE = rp.length === 1 ? analyzer.positionToOffset(rpSrc, rp[0].range.end)   : -1;
test(rpS !== -1 && rpSrc.substring(rpS, rpE) === 'Upload Complete', 'range: spans the inner content exactly (no quotes)');
test(rpS !== -1 && rpSrc[rpS - 1] === "'" && rpSrc[rpE] === "'", 'range: bounded by the surrounding quote chars');

// 2. Whitespace is no part of the call: a space between .add and ( changes nothing.
test(addStrDiags("foam.CLASS({ package:'t', name:'WS1', methods:[ function render(){ this.add( 'Spaced Out' ); } ] })").length === 1, "whitespace: .add( 'x' ) with inner spaces flagged");
test(addStrDiags("foam.CLASS({ package:'t', name:'WS2', methods:[ function render(){ this.add(\n        'Newline Arg'); } ] })").length === 1, 'whitespace: .add( newline + string ) flagged');
test(addStrDiags("foam.CLASS({ package:'t', name:'WS3', methods:[ function render(){ this.add ('Spaced Call'); } ] })").length === 1, 'whitespace: a space between .add and ( is flagged');

// 3. Look-alike method names must NOT match — only an exact .add( call counts.
test(addStrDiags("foam.CLASS({ package:'t', name:'AA', methods:[ function render(){ this.addAll('Some Items'); } ] })").length === 0, "look-alike: .addAll('Some Items') not flagged");
test(addStrDiags("foam.CLASS({ package:'t', name:'RA', methods:[ function render(){ this.readd('Re Add'); } ] })").length === 0, "look-alike: .readd('Re Add') not flagged");

// 4. Nested-body descent — an .add() inside a callback within render is found.
test(addStrDiags("foam.CLASS({ package:'t', name:'NCB', methods:[ function render(){ this.data.sub(function(){ this.add('Deep Text'); }); } ] })").length === 1, 'nested: .add() inside a callback within render is flagged');

// 5. Double-quoted argument flavor flagged (parity with single-quoted).
test(addStrDiags("foam.CLASS({ package:'t', name:'DQ2', methods:[ function render(){ this.add(\"Hello World\"); } ] })").length === 1, 'double-quoted: this.add("Hello World") flagged once');

// 6. Escaped-quote argument flagged exactly once (detection, not just extract).
test(addStrDiags("foam.CLASS({ package:'t', name:'AP2', methods:[ function render(){ this.add('Don\\'t save'); } ] })").length === 1, "escaped quote: this.add('Don\\'t save') flagged once");

// --- cssTokens map + pair forms are recognized (CSSTokenModelRefinement adapt) ---
(function() {
  var mapForm = [
    "foam.CLASS({",
    "  package: 'lsptest.css', name: 'MapForm',",
    "  cssTokens: { brandInk: '#123456' },",
    "  css: '^ { color: $brandInk; }'",
    "});"
  ].join('\n');
  var pairForm = [
    "foam.CLASS({",
    "  package: 'lsptest.css', name: 'PairForm',",
    "  cssTokens: [ ['brandPaper', '#fefefe'] ],",
    "  css: '^ { background: $brandPaper; }'",
    "});"
  ].join('\n');
  var objForm = [
    "foam.CLASS({",
    "  package: 'lsptest.css', name: 'ObjForm',",
    "  cssTokens: [ { name: 'brandEdge', value: '#000001' } ],",
    "  css: '^ { border-color: $brandEdge; } .x { color: $noSuchToken; }'",
    "});"
  ].join('\n');

  function unknownTokenDiags(text, name) {
    var diags = diagWithTokens.handle(text, 'file:///tmp/lsptest-css-' + name + '.js');
    return diags.filter(function(d) { return d.message.indexOf('Unknown CSS token') !== -1; });
  }

  test(unknownTokenDiags(mapForm, 'map').length === 0,
    'map-form cssTokens recognized — no false Unknown CSS token');
  test(unknownTokenDiags(pairForm, 'pair').length === 0,
    'pair-form cssTokens recognized — no false Unknown CSS token');
  var objDiags = unknownTokenDiags(objForm, 'obj');
  test(objDiags.length === 1 && objDiags[0].message.indexOf('noSuchToken') !== -1,
    'object form still validates AND genuinely unknown tokens still flagged');
})();



// === tableColumns accepts actions (#5169) ===
// foam.u2.table.UnstyledTableView renders actions listed in tableColumns as
// row buttons, so an action name there is valid. searchColumns filters on
// properties only, so an action name there is still flagged.
section('DiagnosticsHandler tableColumns actions (#5169)');

var colActSrc = "foam.CLASS({\n" +
  "  package: 'test',\n" +
  "  name: 'ColActDemo',\n" +
  "  tableColumns: [ 'name', 'reflow', 'bogusCol' ],\n" +
  "  searchColumns: [ 'name', 'reflow' ],\n" +
  "  properties: [ { class: 'String', name: 'name' } ],\n" +
  "  actions: [ { name: 'reflow', code: function() {} } ]\n" +
  "})";
var colActDiags = diagHandler.handle(colActSrc);
test(!colActDiags.some(function(d) { return d.message.indexOf("action 'reflow'") !== -1; }),
  'tableColumns: own action name NOT flagged');
test(colActDiags.some(function(d) { return d.message.indexOf("Property or action 'bogusCol'") !== -1; }),
  'tableColumns: unknown name still flagged (mentions actions)');
test(colActDiags.some(function(d) { return d.message.indexOf("Property 'reflow'") !== -1; }),
  'searchColumns: action name IS flagged (properties only)');
test(!colActDiags.some(function(d) { return d.message.indexOf("'name'") !== -1; }),
  'both arrays: property name not flagged');


// === Diagnostic tags + relatedInformation, gated on client capability ===
// Diagnostics used to carry only range/severity/code/source/message. Three
// checks now say more: an unused ^class rule is tagged UNNECESSARY (faded),
// a reference to a class or property marked `deprecated:` in its source is
// tagged DEPRECATED (struck through) and points at the declaration, and a bad
// enum literal points at the enum. The extra fields go out only when the
// client declared them in textDocument.publishDiagnostics.
section('Diagnostics — tags + relatedInformation (client-capability gated)');
(function() {
  var ALL_CAPS = { relatedInformation: true, tagSupport: { valueSet: [ 1, 2 ] } };
  function handlerWith(caps) {
    var dh = foam.parse.lsp.handlers.DiagnosticsHandler.create({ index: index });
    dh.clientDiagnosticCaps = caps;
    return dh;
  }
  function byCode(ds, code) { return ds.filter(function(d) { return d.code === code; }); }
  function relFile(d) {
    var r = d.relatedInformation && d.relatedInformation[0];
    return r ? r.location.uri.split('/').pop() : null;
  }

  // Diagnostic.toLSP — the gate itself.
  var D = foam.parse.lsp.Diagnostic;
  var rel = [ { location: { uri: 'file:///x.js', range: { start: { line: 1, character: 0 }, end: { line: 1, character: 0 } } }, message: 'here' } ];
  var d = D.create({ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    message: 'm', tags: [ D.UNNECESSARY, D.DEPRECATED ], relatedInformation: rel });
  var bare = d.toLSP();
  test(! ( 'tags' in bare ) && ! ( 'relatedInformation' in bare ),
    'toLSP with no client caps: neither tags nor relatedInformation is sent');
  test(JSON.stringify(d.toLSP(ALL_CAPS).tags) === '[1,2]' && d.toLSP(ALL_CAPS).relatedInformation === rel,
    'toLSP with full caps: both tags and relatedInformation are sent');
  test(JSON.stringify(d.toLSP({ tagSupport: { valueSet: [ 2 ] } }).tags) === '[2]',
    'toLSP filters tags to the client-declared valueSet');
  test(! ( 'relatedInformation' in d.toLSP({ relatedInformation: false, tagSupport: { valueSet: [ 1, 2 ] } }) ),
    'toLSP: relatedInformation: false keeps relatedInformation off the wire');
  test(! ( 'tags' in D.create({ message: 'plain' }).toLSP(ALL_CAPS) ),
    'toLSP: a diagnostic with no tags sends no empty tags array');

  // Deprecated class reference: foam.u2.DetailView declares
  // `deprecated: 'Use SectionedDetailView or VerticalDetailView.'`.
  var depSrc = "foam.CLASS({\n  package: 'test',\n  name: 'DepUser',\n" +
    "  extends: 'foam.u2.DetailView',\n" +
    "  requires: [ 'foam.u2.wizard.StepWizardConfig', 'foam.lang.FObject' ],\n" +
    "  methods: [ function f() {\n" +
    "    this.StepWizardConfig.create({ wizardView: 'x', allowSkipping: true });\n  } ]\n})";
  var full = handlerWith(ALL_CAPS).handle(depSrc, '');
  var depCls = byCode(full, 'deprecated-class');
  test(depCls.length === 1 && depCls[0].range.start.line === 3 &&
       depCls[0].message.indexOf('Use SectionedDetailView') !== -1,
    'deprecated-class: extends foam.u2.DetailView flagged once, on its line, with the marker text');
  test(depCls.length === 1 && depCls[0].severity === 4 && JSON.stringify(depCls[0].tags) === '[2]',
    'deprecated-class: HINT tagged DEPRECATED (2)');
  test(depCls.length === 1 && relFile(depCls[0]) === 'DetailView.js',
    'deprecated-class: relatedInformation points at DetailView.js');
  test(! full.some(function(x) { return /FObject/.test(x.message); }),
    'deprecated-class: a non-deprecated class reference is not flagged');

  // The grammar records the registered prefix of an unknown id; that
  // record must not borrow the prefix class's deprecation.
  var prefixSrc = depSrc.replace("extends: 'foam.u2.DetailView'", "extends: 'foam.u2.DetailViewNope'");
  test(byCode(handlerWith(ALL_CAPS).handle(prefixSrc, ''), 'deprecated-class').length === 0,
    'deprecated-class: an unknown id that starts with a deprecated class id is not flagged');
  var aliasSrc = "foam.CLASS({\n  package: 'test',\n  name: 'DepAlias',\n" +
    "  requires: [ 'foam.u2.DetailView as DV' ]\n})";
  test(byCode(handlerWith(ALL_CAPS).handle(aliasSrc, ''), 'deprecated-class').length === 1,
    'deprecated-class: a requires entry renaming the deprecated class is still flagged');

  // Deprecated property: StepWizardConfig.wizardView is `deprecated: true`.
  var depProp = byCode(full, 'deprecated-property');
  test(depProp.length === 1 && depProp[0].message.indexOf("'wizardView'") !== -1 &&
       depProp[0].range.start.line === 6,
    'deprecated-property: the wizardView key in .create({}) is flagged (allowSkipping is not)');
  test(depProp.length === 1 && JSON.stringify(depProp[0].tags) === '[2]' &&
       relFile(depProp[0]) === 'StepWizardConfig.js',
    'deprecated-property: tagged DEPRECATED, related to StepWizardConfig.js');

  // A subclass that re-declares an ancestor's deprecated property owns it:
  // no HINT. The fixture subclass is registered for real, since the owner is
  // looked up in the registry.
  foam.CLASS({ package: 'test.dep', name: 'WizOverride',
    extends: 'foam.u2.wizard.StepWizardConfig',
    properties: [ { class: 'String', name: 'wizardView' } ] });
  var overSrc = "foam.CLASS({\n  package: 'test',\n  name: 'OverUser',\n" +
    "  requires: [ 'test.dep.WizOverride' ],\n  methods: [ function f() {\n" +
    "    this.WizOverride.create({ wizardView: 'x' });\n  } ]\n})";
  test(byCode(handlerWith(ALL_CAPS).handle(overSrc, ''), 'deprecated-property').length === 0,
    'deprecated-property: a subclass re-declaring the deprecated property is not flagged');
  foam.CLASS({ package: 'test.dep', name: 'WizInherit', extends: 'foam.u2.wizard.StepWizardConfig' });
  var inhSrc = overSrc.replace(/WizOverride/g, 'WizInherit');
  test(byCode(handlerWith(ALL_CAPS).handle(inhSrc, ''), 'deprecated-property').length === 1,
    'deprecated-property: a subclass inheriting it unchanged is still flagged');

  // Unused ^class rule: tagged UNNECESSARY.
  var cssSrc = "foam.CLASS({\n  package: 'test',\n  name: 'TagCss',\n" +
    "  css: `\n    ^live { color: red; }\n    ^dead { color: blue; }\n  `,\n" +
    "  methods: [ function render() { this.addClass(this.myClass('live')); } ]\n})";
  var cssFull = handlerWith(ALL_CAPS).handle(cssSrc, '').filter(function(x) { return /Unused CSS class/.test(x.message); });
  test(cssFull.length === 1 && JSON.stringify(cssFull[0].tags) === '[1]',
    'unused CSS class: tagged UNNECESSARY (1)');
  var cssOnly2 = handlerWith({ tagSupport: { valueSet: [ 2 ] } }).handle(cssSrc, '')
    .filter(function(x) { return /Unused CSS class/.test(x.message); });
  test(cssOnly2.length === 1 && ! ( 'tags' in cssOnly2[0] ),
    'unused CSS class: a client supporting only DEPRECATED gets no tags on it');

  // Bad enum literal: related to the enum declaration.
  var enumSrc = "foam.CLASS({\n  requires: ['foam.core.app.Health'],\n  methods: [ function f() {\n" +
    "    this.Health.create({ status: 'BOGUS' });\n  } ]\n})";
  var enumDiag = handlerWith(ALL_CAPS).handle(enumSrc, '')
    .filter(function(x) { return /not a valid foam.core.app.HealthStatus/.test(x.message); });
  test(enumDiag.length === 1 && relFile(enumDiag[0]) === 'HealthStatus.js',
    'bad enum value: relatedInformation points at the enum declaration');

  // No caps: same diagnostics, no extra fields.
  var none = handlerWith(null).handle(depSrc, '');
  test(byCode(none, 'deprecated-class').length === 1 && byCode(none, 'deprecated-property').length === 1,
    'no client caps: the deprecation diagnostics are still reported');
  test(! none.some(function(x) { return 'tags' in x || 'relatedInformation' in x; }),
    'no client caps: no diagnostic carries tags or relatedInformation');
})();

// Over the wire: initialize is where server.js learns the client's
// publishDiagnostics capability, so a didOpen after an initialize that
// declared it carries tags, and one after an initialize that did not, does not.
module.exports.done = h.withServerLane(async function() {
  section('server.js — publishDiagnostics tags follow the client capability');
  var origWrite = process.stdout.write;
  var wsDir = null;
  try {
    var frames = [], inBuf = Buffer.alloc(0);
    process.stdout.write = function(chunk) {
      inBuf = Buffer.concat([ inBuf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), 'utf8') ]);
      for ( ; ; ) {
        var hEnd = inBuf.indexOf('\r\n\r\n');
        if ( hEnd === -1 ) break;
        var m = /Content-Length:\s*(\d+)/i.exec(inBuf.slice(0, hEnd).toString('utf8'));
        if ( ! m ) { inBuf = inBuf.slice(hEnd + 4); continue; }
        var len = parseInt(m[1], 10);
        if ( inBuf.length < hEnd + 4 + len ) break;
        try { frames.push(JSON.parse(inBuf.slice(hEnd + 4, hEnd + 4 + len).toString('utf8'))); } catch (e) {}
        inBuf = inBuf.slice(hEnd + 4 + len);
      }
      return true;
    };
    function send(msg) {
      var json = JSON.stringify(msg);
      process.stdin.emit('data', Buffer.from('Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json, 'utf8'));
    }
    function waitFor(pred, what) {
      return new Promise(function(resolve, reject) {
        var deadline = Date.now() + h.WAIT_MS;
        (function poll() {
          for ( var i = 0 ; i < frames.length ; i++ ) if ( pred(frames[i]) ) return resolve(frames[i]);
          if ( Date.now() > deadline ) return reject(new Error('timed out waiting for ' + what));
          setTimeout(poll, 10);
        })();
      });
    }
    function boot() {
      process.stdin.removeAllListeners('data');
      require('../src/server').start();
      process.stdin.removeAllListeners('end');
      frames = []; inBuf = Buffer.alloc(0);
    }

    wsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flsp-tags-'));
    var file = path.join(wsDir, 'TagTarget.js');
    var src  = "foam.CLASS({\n  package: 'test',\n  name: 'TagTarget',\n  extends: 'foam.u2.DetailView'\n})";
    fs.writeFileSync(file, src);
    var uri = 'file://' + file;

    async function openWith(id, caps) {
      boot();
      send({ jsonrpc: '2.0', id: id, method: 'initialize', params: { rootUri: 'file://' + wsDir, capabilities: caps } });
      await waitFor(function(f) { return f.id === id && f.result; }, 'initialize ' + id);
      send({ jsonrpc: '2.0', method: 'textDocument/didOpen', params: {
        textDocument: { uri: uri, languageId: 'javascript', version: 1, text: src } } });
      var pub = await waitFor(function(f) {
        return f.method === 'textDocument/publishDiagnostics' && f.params.uri === uri;
      }, 'publishDiagnostics ' + id);
      return pub.params.diagnostics.filter(function(x) { return x.code === 'deprecated-class'; });
    }

    var withCaps = await openWith(1, { textDocument: { publishDiagnostics: {
      relatedInformation: true, tagSupport: { valueSet: [ 1, 2 ] } } } });
    test(withCaps.length === 1 && JSON.stringify(withCaps[0].tags) === '[2]' &&
         withCaps[0].relatedInformation && withCaps[0].relatedInformation.length === 1,
      'client declaring tagSupport + relatedInformation gets both on the pushed diagnostic');

    var without = await openWith(2, {});
    test(without.length === 1 && ! ( 'tags' in without[0] ) && ! ( 'relatedInformation' in without[0] ),
      'client declaring neither gets the same diagnostic without tags or relatedInformation');

    // Pull lane: textDocument.diagnostic's own declaration wins field by
    // field; an undeclared field falls back to publishDiagnostics.
    async function pull(id) {
      send({ jsonrpc: '2.0', id: id, method: 'textDocument/diagnostic', params: { textDocument: { uri: uri } } });
      var res = await waitFor(function(f) { return f.id === id && f.result; }, 'pull ' + id);
      return res.result.items.filter(function(x) { return x.code === 'deprecated-class'; });
    }
    await openWith(3, { textDocument: {
      publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [ 1, 2 ] } },
      diagnostic: { relatedInformation: false, tagSupport: { valueSet: [ 1 ] } } } });
    var pulledOwn = await pull(4);
    test(pulledOwn.length === 1 && ! ( 'tags' in pulledOwn[0] ) && ! ( 'relatedInformation' in pulledOwn[0] ),
      'pull lane: textDocument.diagnostic declarations override publishDiagnostics');
    await openWith(5, { textDocument: {
      publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [ 2 ] } },
      diagnostic: { dynamicRegistration: false } } });
    var pulledFallback = await pull(6);
    test(pulledFallback.length === 1 && JSON.stringify(pulledFallback[0].tags) === '[2]' &&
         pulledFallback[0].relatedInformation && pulledFallback[0].relatedInformation.length === 1,
      'pull lane: undeclared fields fall back to publishDiagnostics');
  } catch (e) {
    test(false, 'publishDiagnostics capability lane threw: ' + ( e && e.stack ? e.stack : e ));
  } finally {
    process.stdout.write = origWrite;
    process.stdin.removeAllListeners('data');
    process.stdin.removeAllListeners('end');
    process.stdin.pause();
    if ( wsDir ) { try { fs.rmSync(wsDir, { recursive: true, force: true }); } catch (e) {} }
  }
});

// The recheck of the files a save touches leaves the event loop between two files:
// a request that arrives during the first is answered before the second.
module.exports.done = Promise.all([ module.exports.done, h.withServerLane(async function() {
  section('server.js — requests are answered while the affected files are checked');
  var PassThrough = require('stream').PassThrough;
  var dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'flsp slices-')));
  var paths = [ 'Saved', 'One', 'Open', 'Two', 'Three', 'Four' ].map(function(n) { return path.join(dir, n + '.js'); });
  paths.forEach(function(p) {
    fs.writeFileSync(p, "foam.CLASS({ package: 'test.slices', name: '" + path.basename(p, '.js') + "' });\n");
  });
  // As an editor sends it: the folder's space is encoded.
  var uriOf = function(i) { return encodeURI('file://' + paths[i]); };
  var input = new PassThrough(), output = new PassThrough(), got = '', events = [], server;
  var analyzer = foam.parse.lsp.handlers.WorkspaceAnalyzer.prototype, indexProto = foam.parse.lsp.FoamIndex.prototype;
  var realAnalyze = analyzer.analyzeFiles, realAffected = indexProto.getAffectedFiles, realError = console.error;
  var saves = 0, ends = [], seen = {};   // request id -> had the last file's diagnostics come before its answer
  var send = function(msg) {
    var json = JSON.stringify(Object.assign({ jsonrpc: '2.0' }, msg));
    input.write('Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json);
  };
  var open = function(i) {
    send({ method: 'textDocument/didOpen', params: {
      textDocument: { uri: uriOf(i), languageId: 'javascript', version: 1, text: fs.readFileSync(paths[i], 'utf8') } } });
  };
  try {
    await new Promise(function(resolve, reject) {
      var limit = setTimeout(function() { reject(new Error('no end after ' + events.join())); }, 150000);
      // The second save touches one file only.
      indexProto.getAffectedFiles = function() { return saves++ ? [ paths[5] ] : paths.slice(0, 5); };
      console.error = function(line) {
        if ( ! /affected reanalyze/.test(line) ) return realError.apply(console, arguments);
        ends.push(line);
        clearTimeout(limit);
        setImmediate(function() { send({ id: 79, method: 'foam/affectedChecked', params: {} }); });
        setTimeout(resolve, 100);
      };
      analyzer.analyzeFiles = function(batch) {
        events.push(batch.map(function(p) { return path.basename(p, '.js'); }).join('+'));
        // In a turn of its own, as a real request comes: this stream delivers inside the write.
        if ( events.length === 1 ) setImmediate(function() {
          send({ id: 77, method: 'textDocument/hover', params: { textDocument: { uri: uriOf(2) }, position: { line: 0, character: 0 } } });
        });
        if ( /Two/.test(events[events.length - 1]) ) setImmediate(function() {
          send({ method: 'textDocument/didSave', params: { textDocument: { uri: uriOf(0) } } });
        });
        return realAnalyze.call(this, batch);
      };
      output.on('data', function(c) {
        got += c;
        if ( /"id":77\b/.test(got) && events.indexOf('answer') === -1 ) events.push('answer');
        [ 78, 79 ].forEach(function(id) {
          if ( ! ( id in seen ) && new RegExp('"id":' + id + '\\b').test(got) ) seen[id] = got.indexOf('"uri":"file://' + paths[5] + '"') !== -1;
        });
      });
      server = require('../src/server').start({ input: input, output: output, quit: function() {} });
      send({ id: 1, method: 'initialize', params: { rootUri: 'file://' + dir, capabilities: {} } });
      open(0);
      open(2);
      send({ method: 'textDocument/didSave', params: { textDocument: { uri: uriOf(0) } } });
      send({ id: 78, method: 'foam/affectedChecked', params: {} });
    });
    test(events.indexOf('answer') > 0 && events.indexOf('answer') < events.indexOf('Two'),
      'a request sent during the check of one file is answered before the next (' + events.join() + ')');
    test(events.filter(function(e) { return e !== 'answer'; }).join() === 'One,Two,Three,Four', 'a save during the run joins what is left, and an open file, the saved one too, is not checked again (' + events.join() + ')');
    test(ends.length === 1 && /: 4 scanned/.test(ends[0]), 'the log line counts the whole run: ' + ends.join());
    test(got.indexOf('"uri":"file://' + paths[4] + '"') !== -1, 'each checked file gets its diagnostics');
    test(seen[78] === true, 'foam/affectedChecked is answered after the last of them, those of a later save too: ' + JSON.stringify(seen));
    test(seen[79] === true, 'and at once when nothing is left to check: ' + JSON.stringify(seen));
  } catch ( e ) {
    test(false, 'affected files lane threw: ' + ( e && e.stack ? e.stack : e ));
  } finally {
    console.error = realError;
    analyzer.analyzeFiles = realAnalyze;
    indexProto.getAffectedFiles = realAffected;
    if ( server ) server.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}) ]);

section('Diagnostics: no warning for what cannot be known');
(function() {
  var os = require('os');
  var roots = globalThis.__foamLSPRoots__;
  var saved = roots.project;
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lsp-unlisted-'));
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'OtherName.js'),
    "foam.CLASS({ package: 'test.unlisted', name: 'Elsewhere' });\n");
  fs.writeFileSync(path.join(dir, 'src', 'Life.js'),
    "foam.FSM({ package: 'test.unlisted', name: 'Life' });\n");
  [ 'One.js', 'Two.js' ].forEach(function(f) {
    fs.writeFileSync(path.join(dir, 'src', f), "foam.CLASS({ package: 'test.unlisted', name: 'Twice' });\n");
  });
  fs.writeFileSync(path.join(dir, 'src', 'pom.js'), "foam.POM({ name: 'p', files: [] });\n");
  roots.project = dir;
  index.declFiles_ = index.declIndex_ = index.unlisted_ = null;
  function messages(text) {
    return diagHandler.handle(text).map(function(d) { return d.message; });
  }
  try {
    var listedFile = index.getFilePath('foam.u2.DetailView'), readOne = index.readDeclarations_, readListed = false;
    index.readDeclarations_ = function(f) {
      if ( f === listedFile ) readListed = true;
      return readOne.apply(this, arguments);
    };
    try {
      test(! index.classDeclared('test.unlisted.Nowhere') && index.classDeclared('test.unlisted.Elsewhere') &&
        ! readListed && ! index.declFiles_, 'whether a class is declared is told without reading the files a POM lists');
    } finally {
      index.readDeclarations_ = readOne;
    }
    var added = path.join(dir, 'src', 'Added.js');
    fs.writeFileSync(added, "foam.CLASS({ package: 'test.unlisted', name: 'Added' });\n");
    index.reindexPath(added, 'class');
    test(index.classDeclared('test.unlisted.Added') && ! index.declFiles_, 'a save after that read shows its class');

    var uses = messages("foam.CLASS({\n  package: 'test.unlisted', name: 'User',\n" +
      "  extends: 'test.unlisted.Elsewhere',\n  requires: [ 'test.unlisted.Nowhere', 'test.unlisted.Life' ],\n" +
      "  tableColumns: [ 'fromParent' ],\n  properties: [\n" +
      "    { name: 'a', expression: function(fromParent) { return fromParent; }, javaFactory: 'return getFromParent();' }\n  ]\n});");
    test(! uses.some(function(m) { return m.indexOf('test.unlisted.Elsewhere') !== -1 && /Unknown class/.test(m); }),
      'a class declared by a file no POM lists is not unknown');
    test(! uses.some(function(m) { return m.indexOf('test.unlisted.Life') !== -1; }),
      'a class declared with a call of the app, such as foam.FSM, is not unknown');
    test(uses.some(function(m) { return m === "Unknown class: 'test.unlisted.Nowhere'"; }),
      'a class no file declares is still unknown');
    test(! uses.some(function(m) { return /fromParent|FromParent/.test(m); }),
      'nothing is missing from a class whose parent is not loaded (got ' + uses.join(' / ') + ')');

    var own = messages("foam.CLASS({\n  package: 'test.unlisted', name: 'Elsewhere',\n" +
      "  extends: 'foam.dao.ProxyDAO',\n  tableColumns: [ 'of', 'noColumn' ],\n  properties: [\n" +
      "    { name: 'a', expression: function(delegate, noArg) { return noArg; }, javaFactory: 'getDelegate(); getNoGetter();' }\n  ]\n});").join(' / ');
    test(/noColumn/.test(own) && /noArg/.test(own) && /[nN]oGetter/.test(own) && ! /'of'|delegate|getDelegate/.test(own),
      'a class no POM lists is still checked when its parents are loaded (got ' + own + ')');

    fs.writeFileSync(path.join(dir, 'src', 'OtherName.js'),
      "foam.CLASS({ package: 'test.unlisted', name: 'Renamed' });\n");
    index.reindexPath(path.join(dir, 'src', 'OtherName.js'), 'class');
    test(! index.classDeclared('test.unlisted.Elsewhere') && index.classDeclared('test.unlisted.Renamed'),
      'a class renamed in such a file is unknown under its old name after the save');

    [ 'Two.js', 'One.js' ].forEach(function(f, i) {
      fs.writeFileSync(path.join(dir, 'src', f), "foam.CLASS({ package: 'test.unlisted', name: 'Not" + f[0] + "' });\n");
      index.reindexPath(path.join(dir, 'src', f), 'class');
      test(index.classDeclared('test.unlisted.Twice') === ( i === 0 ),
        'a class two files declare is unknown only once both renamed it: ' + f);
    });

    // A save registers a class whose parent is not loaded: it cannot be built.
    foam.CLASS({ package: 'test.unlisted', name: 'Mid', extends: 'test.unlisted.Life', properties: [ 'fromMid' ] });
    var kid = messages("foam.CLASS({\n  package: 'test.unlisted', name: 'Kid', extends: 'test.unlisted.Mid',\n" +
      "  tableColumns: [ 'fromMid' ],\n  properties: [ { name: 'a', expression: function(fromMid) { return fromMid; } } ]\n});");
    test(kid.length === 0, 'nothing is missing from a class whose parent cannot be built (got ' + kid.join(' / ') + ')');

    var listed = index.getFilePath('foam.u2.DetailView');
    var inBuild = diagHandler.handle("foam.CLASS({\n  package: 'foam.u2', name: 'DetailView',\n" +
      "  requires: [ 'test.unlisted.Life', 'foam.util.SafetyUtil' ]\n});", 'file://' + listed).map(function(d) { return d.message; });
    test(inBuild.indexOf("Unknown class: 'test.unlisted.Life'") !== -1 && inBuild.indexOf("Unknown class: 'foam.util.SafetyUtil'") !== -1,
      'a file a POM lists cannot name a class no POM lists, nor one only java has (got ' + inBuild.join(' / ') + ')');

    var scr = path.join(dir, 'src', 'Scr.js'), ids = [ 'One', 'Two' ].map(function(n) {
      fs.writeFileSync(scr, "foam.SCRIPT({ package: 'test.unlisted', name: 'Scr" + n + "', code: function() {} });\n");
      index.reindexPath(scr);
      return [ 'One', 'Two' ].filter(function(m) { return index.scriptDeclared('test.unlisted.Scr' + m); }).join();
    });
    test(ids.join(' ') === 'One Two', 'a saved file has its new script and not its old one (got ' + ids.join(' ') + ')');

    test(index.classDeclared('test.unlisted.Life'), 'sanity: Life is declared');
    fs.unlinkSync(path.join(dir, 'src', 'Life.js'));
    test(! index.classDeclared('test.unlisted.Life'), 'a class goes with its file, when no POM lists that');

    // The same text answers differently once the class it names exists.
    var later = "foam.CLASS({\n  package: 'test.later', name: 'User',\n  extends: 'test.later.Dep',\n" +
      "  properties: [ { name: 'a', expression: function(dep) { return dep; } } ]\n});";
    var before = messages(later);
    foam.CLASS({ package: 'test.later', name: 'Dep', properties: [ 'dep' ] });
    test(before.some(function(m) { return /does not exist/.test(m); }) && messages(later).length === 0,
      'findings are not kept from the last call for the same text');
  } finally {
    roots.project = saved;
    index.declFiles_ = index.declIndex_ = index.unlisted_ = null;
    fs.rmSync(dir, { recursive: true, force: true });
  }
})();

(function() {
  function unused(css, methods, extra) {
    var text = "foam.CLASS({\n  package: 'test.css', name: 'V" + (++unused.n) + "',\n  css: `" + css +
      "`,\n" + (extra || '') + "  methods: [ " + methods + " ]\n});";
    return diagHandler.handle(text).filter(function(d) { return /Unused CSS class/.test(d.message); }).length;
  }
  unused.n = 0;
  test(unused('<<status-done { }', "function render(x) { this.addClass(this.myClass('status-' + x)); }") === 0,
    'CSS: a name built from a literal and a value hides the warning');
  test(unused('<<status-done { }', "function render(x) { this.addClass(this.myClass(`status-${x}`)); }") === 0,
    'CSS: a name built in a template hides the warning');
  test(unused('<<status-done { }', "function render(x) { this.addClass(this.myClass() + '-' + x); }") === 0,
    'CSS: a name built on myClass() hides the warning');
  test(unused('<<level-1 { }', "function render(x) { this.addClass(`${this.myClass()}-level-${x}`); }") === 0,
    'CSS: a name built in a template that holds myClass() hides the warning');
  test(unused('<<label { }', "function render() { this.addClass(this.myClass('no-label')); }") === 1,
    'CSS: the name of another class that ends the same way is no use');
  test(unused('<<total { }', "function render() { return 'a' + this.total + 'b'; }") === 1,
    'CSS: a word of the code between two strings is no use');
  test(unused('<<done { }', "function render() { this.addClass('x done'); }") === 0,
    'CSS: a name in a string is used');
  test(unused('<<done { }', "function render() {}",
    "  properties: [ { name: 'p', tableCellFormatter: function() { this.addClass(this.myClass('done')); } } ],\n") === 0,
    'CSS: a property function uses a name');
  test(unused('<<gone { }', "function render() { this.addClass(this.myClass('kept'), this.myClass()); }") === 1,
    'CSS: a name no code holds is still unused');
  test(unused('<<gone { }', "function render() { this.addClass(this.myClass( 'kept' ), this.myClass( )); }") === 1,
    'CSS: a space inside myClass( ) does not hide an unused name');

  foam.CLASS({ package: 'test.css', name: 'Base', css: '<<sub-only { }' });
  foam.CLASS({ package: 'test.css', name: 'Sub', extends: 'test.css.Base',
    methods: [ function render() { return this.myClass('sub-only'); } ] });
  index.invalidateAll();
  test(diagHandler.handle("foam.CLASS({\n  package: 'test.css', name: 'Base',\n  css: `<<sub-only { }`\n});")
    .filter(function(d) { return /Unused CSS class/.test(d.message); }).length === 0,
    'CSS: a subclass applies the name');

  var getSubclasses = index.getSubclasses, calls = 0;
  index.getSubclasses = function(id) {
    if ( ++calls > 100 ) throw new Error('endless');
    return id === 'test.css.Base' ? [ 'test.css.Base', 'test.css.Sub' ] : [];
  };
  try {
    diagHandler.handle("foam.CLASS({\n  package: 'test.css', name: 'Base',\n  css: `<<sub-only { }`\n});");
  } catch (e) {}
  index.getSubclasses = getSubclasses;
  test(calls > 0 && calls < 100, 'CSS: a class that extends itself does not loop');

  // A value in a model can be a live object, whose getters may throw.
  var live = Object.defineProperty({}, 'params', { enumerable: true, get: function() { throw new Error('read'); } });
  test(diagHandler.codeText_({ properties: [ { name: 'a', value: { x: live, value: 'held' } } ] }).indexOf("'held'") !== -1,
    'CSS: reading the code of a model runs no getter');

  // The css can be in the class that inherits the code, too.
  foam.CLASS({ package: 'test.css', name: 'Applies', extends: 'foam.u2.Element',
    methods: [ function render() { return this.myClass('from-parent'); } ] });
  foam.CLASS({ package: 'test.css', name: 'Shared', css: '<<mixed { }' });
  foam.CLASS({ package: 'test.css', name: 'Mixes', extends: 'foam.u2.Element', mixins: [ 'test.css.Shared' ],
    methods: [ function render() { return this.myClass('mixed'); } ] });
  index.invalidateAll();
  function names(head, css) {
    return diagHandler.handle("foam.CLASS({\n  package: 'test.css', " + head + ",\n  css: `" + css + "`\n});")
      .filter(function(d) { return /Unused CSS class/.test(d.message); })
      .map(function(d) { return /<<([\w-]+)/.exec(d.message)[1]; }).join();
  }
  test(names("name: 'Child', extends: 'test.css.Applies'", '<<from-parent { } <<gone { }') === 'gone',
    'CSS: a parent applies the name, and a name it does not hold is still unused');
  test(names("name: 'R', refines: 'test.css.Applies'", '<<from-parent { } <<gone { }') === 'gone',
    'CSS: the class a refinement refines applies the name');
  test(names("name: 'Shared'", '<<mixed { } <<gone { }') === 'gone',
    'CSS: a class that mixes the css in applies the name');
})();

(function() {
  i18nHandler.targetLanguages = [ 'fr' ];
  [ "// the user's name", "/* the user's name */" ].forEach(function(comment) {
    var commented = "foam.CLASS({\n  name: 'C',\n  messages: [\n    " + comment +
      "\n    { name: 'HELLO', message: 'Hello' }\n  ]\n});";
    test(i18nHandler.scanMissingLanguages_('file:///C.js', commented).length === 1 &&
         !! i18nHandler.buildMessageMapEdit(commented, 'HELLO', { fr: 'Bonjour' }, 'file:///C.js'),
      'i18n: an apostrophe in a comment does not hide the entry: ' + comment);
  });
  var inMap = "foam.CLASS({\n  name: 'C',\n  messages: [ { name: 'HELLO', message: 'Hello', messageMap: {\n" +
    "    // don't\n    en: 'Hello' } } ]\n});";
  test(!! i18nHandler.buildMessageMapEdit(inMap, 'HELLO', { fr: 'Bonjour' }, 'file:///C.js'),
    'i18n: an apostrophe in a comment inside a messageMap');
  var enumText = "foam.ENUM({\n  name: 'E',\n  messages: [ { name: 'HELLO', message: 'Hello' } ],\n  values: [ 'A' ]\n});";
  test(i18nHandler.scanMissingLanguages_('file:///E.js', enumText).length === 1,
    'i18n: the messages of an ENUM file are scanned');
  var both = "foam.ENUM({ name: 'E', values: [ 'A' ] });\nfoam.CLASS({\n  name: 'C',\n  messages: [ { name: 'HELLO', message: 'Hello' } ]\n});";
  test(i18nHandler.scanMissingLanguages_('file:///C.js', both).length === 1,
    'i18n: an ENUM beside the class does not hide its messages');
})();

(function() {
  foam.ENUM({ package: 'test.enums', name: 'Unit', values: [ { name: 'MINUTE', value: 'm' } ] });
  foam.CLASS({ package: 'test.enums', name: 'Holder',
    properties: [ { class: 'Enum', of: 'test.enums.Unit', name: 'unit' } ] });
  function invalid(value) {
    return diagHandler.handle("foam.CLASS({\n  name: 'C',\n  methods: [ function f() { test.enums.Holder.create({ unit: " +
      value + " }); } ]\n});").filter(function(d) { return /is not a valid/.test(d.message); }).length;
  }
  test(! invalid("'minute'") && ! invalid("'m'") && ! invalid("'0'") && !! invalid("'hour'") && !! invalid("'7'"),
    'an enum value FOAM adapts is not reported, another is');
})();

test(diagHandler.handle("foam.CLASS({\n  package: 'test.css', name: 'Tags',\n  css: `<<tr { } <<label { }`,\n" +
  "  methods: [ function render() { this.start('tr').addClass('label').end(); } ]\n});")
  .filter(function(d) { return /Unused CSS class/.test(d.message); }).length === 2,
  'CSS: a tag name or a plain addClass() is not a use');

// === The checks read the syntax tree and the Java binder ===
section('Diagnostics from the tree');

(function() {
  function messages(text, uri) {
    return diagHandler.handle(text, uri || 'file:///tree/C.js').map(function(d) { return d.message; });
  }
  function has(text, part) { return messages(text).some(function(m) { return m.indexOf(part) !== -1; }); }

  var computed = "foam.CLASS({\n  package: 'test.tree', name: 'Computed',\n" +
    "  properties: [ foam.u2.view.ChoiceView.CHOICES ],\n  requires: [ 'test.tree.Nope' ],\n" +
    "  tableColumns: [ 'fromElsewhere' ],\n" +
    "  methods: [ function f() { foam.core.ruler.Rule.create({ priority: 'high' }); } ]\n});";
  test(has(computed, "Unknown class: 'test.tree.Nope'") && has(computed, 'expects a numeric value'),
    'tree: a member written as a reference does not end the checks');
  test(! has(computed, 'fromElsewhere'), 'tree: a list only code can tell proves no name missing');

  var inner = "foam.CLASS({\n  package: 'test.tree', name: 'Outer',\n" +
    "  classes: [ { name: 'Inner', properties: [ { class: 'FObjectProperty', of: 'test.tree.Nope', name: 'a' } ] } ]\n});";
  test(has(inner, "Unknown class: 'test.tree.Nope'"), 'tree: an inner class is checked');

  var own = "foam.CLASS({ package: 'test.own', name: 'A', classes: [ { name: 'In' } ] });\n" +
    "foam.CLASS({ package: 'foam.lang', name: 'TreeOwnShort', extends: 'foam.lang.Int' });\n" +
    "foam.CLASS({ package: 'test.own', name: 'B', requires: [ 'test.own.A', 'test.own.A.In' ],\n" +
    "  properties: [ { class: 'TreeOwnShort', name: 'r' } ] });";
  test(! messages(own).some(function(m) { return /^Unknown/.test(m); }),
    'tree: a file names its own classes, their inner ones, and a short foam.lang one');

  test(has("foam.CLASS({ package: 'test.tree', name: 'Dq', tableColumns: [ \"nope\" ] });", "Property or action 'nope'"),
    'tree: a double-quoted column is checked');

  var add = "foam.CLASS({ package: 'test.tree', name: 'Add',\n" +
    "  methods: [ function render() { this.add(this.mode === 'done' ? this.DONE : 'Still Working'); } ] });";
  var added = messages(add).filter(function(m) { return /Hardcoded/.test(m); });
  test(added.length === 1 && added[0].indexOf('Still Working') !== -1, 'tree: a compared string is not shown text');

  var colors = "foam.ENUM({ package: 'test.tree', name: 'Colors', values: [\n" +
    "  { name: 'A', color: '#123456' },\n  { name: 'B', color: '#123456' }\n] });";
  var lines = diagHandler.handle(colors).filter(function(d) { return /#123456/.test(d.message); })
    .map(function(d) { return d.range.start.line; });
  test(lines.join() === '1,2', 'tree: each enum colour is reported on its own line (got ' + lines + ')');

  var css = "foam.CLASS({ package: 'test.tree', name: 'Css',\n  css: `\n    ^ { width: ${W}px; color: #123456; }\n  ` });";
  var at = diagHandler.handle(css).filter(function(d) { return /#123456/.test(d.message); })[0];
  test(!! at && css.split('\n')[at.range.start.line].substr(at.range.start.character, 7) === '#123456',
    'tree: css: with ${} is read as written');

  var java = "foam.CLASS({ package: 'test.tree', name: 'Java',\n" +
    "  imports: [ 'DAO treeDAO' ],\n" +
    "  javaImports: [ 'static foam.util.DateUtil.*', 'static test.tree.Helpers.getShared' ],\n" +
    "  javaCode: 'int getHelper() { return 1; }',\n" +
    "  methods: [ { name: 'f', javaCode: `\n" +
    "    // getCommented()\n" +
    "    getTreeDAO(); getHelper(); getShared(); getTimeZoneId(x, \"getQuoted()\");\n" +
    "    getMissing();\n  ` } ]\n});";
  var missing = messages(java).filter(function(m) { return /not found on/.test(m); });
  test(missing.join() === "Property 'missing' not found on test.tree.Java",
    'tree: in a method\'s Java only a getter nothing makes is reported (got ' + missing + ')');

  var thrown = "foam.CLASS({ package: 'test.tree', name: 'Err', extends: 'foam.lang.FOAMException',\n" +
    "  methods: [ { name: 'f', javaCode: 'getSuppressed();' } ] });";
  test(! has(thrown, 'not found on'), 'tree: a class above with javaExtends has methods no model says');

  var wrapped = "foam.CLASS({ package: 'test.tree', name: 'Wrapped', methods: [\n" +
    "  { name: 'memo', code: foam.Function.memoize1(function(v) { return v; }) } ] });";
  var typed = foam.parse.lsp.handlers.TypingChecker.create({ index: index });
  var read = require('../lib/read/models').read;
  test(typed.check(read(wrapped).models[0], wrapped).some(function(f) { return f.code === 'typing-untyped-args' && f.name === 'memo'; }),
    'tree: code wrapped in a call still has its arguments');

  var half = "foam.CLASS({ package: 'test.tree', name: 'Half', extends: 'test.tree.Nope',\n" +
    "  methods: [ function f() { this.x( } ] });";
  test(has(half, "Unknown class: 'test.tree.Nope'"), 'tree: a file with a syntax error is still checked');

  var odd = "foam.CLASS({ name: 'M', messages: [ { name: 'A', message: 'a', messageMap: MAP } ] });";
  test(i18nHandler.scanMissingLanguages_('file:///tree/M.js', odd).length === 0,
    'tree: a messageMap only code can tell proves no language missing');
})();

// === Class-id slot recognition (axiom-driven) ===
section('Diagnostics: class-id slots');

// refines: names a class
var refinesSrc = "foam.CLASS({ refines: " + Q + "foam.u2.View" + Q + ", properties: [] });";
var refinesDiags = diagHandler.handle(refinesSrc);
test(refinesDiags.filter(function(d) { return d.message.indexOf('Unknown') >= 0 }).length === 0,
  'refines: with known class produces no Unknown-class diagnostic');

var refinesBogus = "foam.CLASS({ refines: " + Q + "foo.bar.NoSuchClass" + Q + " });";
var refinesBogusDiags = diagHandler.handle(refinesBogus);
test(refinesBogusDiags.filter(function(d) { return d.message.indexOf('Unknown class') >= 0 }).length === 1,
  'refines: with unknown class produces exactly 1 Unknown-class diagnostic');

// sourceModel/targetModel — RELATIONSHIP class-id slots
var relSrc = "foam.RELATIONSHIP({ sourceModel: " + Q + "foam.u2.View" + Q + ", targetModel: " + Q + "foam.lang.Property" + Q + ", forwardName: " + Q + "a" + Q + ", inverseName: " + Q + "b" + Q + " });";
test(diagHandler.handle(relSrc).filter(function(d) { return d.message.indexOf('Unknown') >= 0 }).length === 0,
  'RELATIONSHIP with known sourceModel/targetModel: no diagnostics');

var relBogus = "foam.RELATIONSHIP({ sourceModel: " + Q + "foo.bar.None" + Q + ", targetModel: " + Q + "foam.lang.Property" + Q + ", forwardName: " + Q + "a" + Q + ", inverseName: " + Q + "b" + Q + " });";
test(diagHandler.handle(relBogus).filter(function(d) { return d.message.indexOf('Unknown class') >= 0 }).length === 1,
  'RELATIONSHIP with bogus sourceModel: 1 Unknown-class diagnostic');

// class: 'foam.x.Y' — a dotted id is a class
var dottedClassSrc = "foam.CLASS({ package: " + Q + "com.example" + Q + ", name: " + Q + "X" + Q + ", properties: [{ class: " + Q + "foam.u2.view.RichChoiceView" + Q + ", name: " + Q + "v" + Q + " }] });";
var dottedDiags = diagHandler.handle(dottedClassSrc);
test(dottedDiags.filter(function(d) { return d.message.indexOf('Unknown') >= 0 }).length === 0,
  'class: with dotted real class produces no Unknown-class diagnostic');

// class: 'String' — short propType still works (no false positive)
var shortClassSrc = "foam.CLASS({ package: " + Q + "com.example" + Q + ", name: " + Q + "X" + Q + ", properties: [{ class: " + Q + "String" + Q + ", name: " + Q + "s" + Q + " }] });";
test(diagHandler.handle(shortClassSrc).filter(function(d) { return d.message.indexOf('Unknown') >= 0 }).length === 0,
  'class: with short propType String produces no diagnostic');

// === Double-quote tolerance + style hint ===
section('Diagnostics: double-quoted class refs');

var dqExtSrc = 'foam.CLASS({ refines: "foam.u2.View" });';
var dqDiags = diagHandler.handle(dqExtSrc);
var hints = dqDiags.filter(function(d) { return d.severity === 4 && d.message.indexOf('single quotes') >= 0 });
test(hints.length === 1,
  'Double-quoted refines: emits 1 hint diagnostic (severity 4)');
test(diagHandler.handle(dqExtSrc).filter(function(d) { return d.severity === 1 || d.severity === 2 }).length === 0,
  'Double-quoted real class: no error/warning, only the style hint');

// `name:` should NOT trigger the class-ref hint when double-quoted
var dqNameSrc = 'foam.CLASS({ package: "com.example", name: "MyClass" });';
test(diagHandler.handle(dqNameSrc).filter(function(d) { return d.message.indexOf('single quotes') >= 0 }).length === 0,
  'Double-quoted name:/package: emits NO class-ref style hint');

// Mismatched quotes (open " close ') do not throw
var mismatchSrc = 'foam.CLASS({ refines: "foam.u2.View' + Q + ' });';
test(diagHandler.handle(mismatchSrc).length >= 0,
  'Mismatched-quote refines: does not throw');

// === Regression: plain-string slots are not class refs ===
// `label`, `documentation`, etc. carry human-readable strings that often
// start with a capitalized word ("Transaction Details"). An over-broad
// class-typed slot list would mis-flag these as Unknown-class diagnostics.
section('Diagnostics: plain-string slots name no class');

[
  ['label',         "'Transaction Details'"],
  ['documentation', "'Reason Code on the Dispute Case'"],
  ['help',          "'Choose a Country to filter'"],
  ['placeholder',   "'Card Number'"]
].forEach(function(row) {
  var slotName = row[0], stringValue = row[1];
  var src = 'foam.CLASS({ package: ' + Q + 'com.example' + Q + ', name: ' + Q + 'X' + Q +
    ', properties: [{ class: ' + Q + 'String' + Q + ', name: ' + Q + 'p' + Q +
    ', ' + slotName + ': ' + stringValue + ' }] });';
  var diags = diagHandler.handle(src);
  var classDiags = diags.filter(function(d) { return d.message.indexOf('Unknown class') >= 0; });
  test(classDiags.length === 0,
    slotName + ': ' + stringValue + ' does NOT trigger Unknown-class diagnostic');
});


// === Review of the tree-read checks ===
section('Diagnostics from the tree: what only code can tell');

(function() {
  function messages(text, uri) {
    return diagHandler.handle(text, uri || 'file:///tree/R.js').map(function(d) { return d.message; });
  }
  function found(text, re, uri) { return messages(text, uri).filter(function(m) { return re.test(m); }); }
  var J = "foam.CLASS({ package: 'test.tree', name: 'R', ";

  var dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'foam-lsp-static-'));
  try {
    var pkg = path.join(dir, 'test', 'tree');
    fs.mkdirSync(pkg, { recursive: true });
    var base = path.join(pkg, 'StaticBase.java');
    fs.writeFileSync(base, 'package test.tree;\npublic class StaticBase {\n  public static int getFromParent() { return 1; }\n}\n');
    fs.writeFileSync(path.join(pkg, 'StaticKid.java'), 'package test.tree;\npublic class StaticKid extends StaticBase {\n  public static int getOwn() { return 1; }\n}\n');
    var uri = 'file://' + path.join(pkg, 'R.js');
    var java = J + "javaImports: [ 'static test.tree.StaticKid.*' ], javaImplements: [ 'java.lang.Runnable' ],\n" +
      "  javaCode: `void g() { getOwn(); getFromParent(); getModelNope(); }`,\n" +
      "  properties: [ { class: 'String', name: 's', javaPostSet: `getOwn(); getPropertyNope();` } ] });";
    var names = found(java, /not found on/, uri).map(function(m) { return m.split("'")[1]; }).join();
    test(names === 'modelNope,propertyNope',
      'java: a static import of a hand-written class and javaImplements leave getters checked (got ' + names + ')');
    fs.writeFileSync(base, fs.readFileSync(base, 'utf8').replace('getFromParent', 'getModelNope'));
    names = found(java, /not found on/, uri).map(function(m) { return m.split("'")[1]; }).join();
    test(names === 'fromParent,propertyNope', 'java: a changed hand-written file is read again (got ' + names + ')');
    test(found(J + "javaImports: [ 'static zz.Nope.*' ], javaCode: `void g() { getQzNope(); }` });", /not found on/, uri).length === 0,
      'java: a static import of a class nothing declares proves no getter missing');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }

  test(found(J + "properties: [ { class: 'String', name: 'id' } ], methods: [ { name: 'f', javaCode: 'getPrimaryKey(); getDeclaringClass();' } ] });", /not found on/).length === 0,
    'java: getPrimaryKey() and getDeclaringClass() are no properties');

  var css = [ '<< { width: ${W}px; }', '${S} { color: red; }', '<< { ${D} }', '@media ${Q} { << { color: red; } }' ];
  test(css.every(function(c) { return found(J + "css: `\n  " + c + "\n` });", /^CSS syntax/).length === 0; }),
    'css: a template with ${} gets no syntax error');
  test(found(J + "css: `\n  << { color: red\n    margin: 0 }\n` });", /^CSS syntax/).length > 0,
    'css: one without ${} still does');

  var script = "foam.SCRIPT({ package: 'test.tree', name: 'Scr', requires: [ 'zz.Nope', 'foam.net.web.HTTPRequestScript' ], code: function() {} });";
  var unknown = found(script, /^Unknown class/);
  test(unknown.join() === "Unknown class: 'zz.Nope'", 'script: requires: is checked, and may name a script (got ' + unknown + ')');
  test(found(script.replace('HTTPRequestScript', 'BaseHTTPRequest').replace('net.web', 'net.node'), /^Unknown class/).length === 1,
    'script: requires: may name what a script registers');

  var MISSING = /does not exist|not found on/;
  var COL = "tableColumns: [ 'fromElsewhere' ], ";
  var EXPR = "{ class: 'String', name: 'e', expression: function(fromElsewhere) { return ''; } }";
  var open = {
    'a spread in an inner class list': J + "classes: [ { name: 'In', properties: [ ...foam.X, " + EXPR + " ] } ] });",
    'a reference in an inner class list': J + "classes: [ { name: 'In', properties: [ foam.X.Y, " + EXPR + " ] } ] });",
    'a spread in the model': J + COL + "...foam.X });",
    'a spread in a property': J + COL + "properties: [ { name: 'a', ...foam.X } ] });",
    'a property name from code': J + COL + "properties: [ { class: 'String', name: SOME } ] });",
    'a model name from code': "foam.CLASS({ package: 'test.tree', name: SOME, " + COL + "});",
    'extends from code': J + "extends: SOME, " + COL + "});",
    'a list from code, for an expression': J + "properties: [ ...foam.X, " + EXPR + " ] });",
    'a list from code, for a Java getter': J + "properties: [ ...foam.X ], javaCode: `void g() { getQzNope(); }` });"
  };
  var reported = Object.keys(open).filter(function(k) { return found(open[k], MISSING).length; });
  test(! reported.length, 'open: nothing is missing from members only code can tell (got ' + reported + ')');
  test(found(J + COL + "properties: [ { class: 'String', name: 'a', value: SOME } ] });", MISSING).length === 1,
    'open: a value from code takes no name away');

  var built = J + "css: `\n  <<row { margin: 0; }\n`,\n  methods: [ { name: 'f', code: (function() { return function() { this.addClass(this.myClass('row')); }; })() } ] });";
  test(found(built, /Unused CSS class/).length === 0, 'css: myClass() in a function code builds is a use');

  var i18n = foam.parse.lsp.handlers.I18nHandler.create({ index: index });
  i18n.targetLanguages = [ 'fr' ];
  var silent = [ "messageMap: { fr: HI }", "messageMap: { ...COMMON }", "messageMap: { [F]: 'Salut' }", "...COMMON" ].filter(function(m) {
    return i18n.scanMissingLanguages_('file:///tree/M.js', "foam.CLASS({ name: 'M', messages: [ { name: 'A', message: 'a', " + m + " } ] });").length;
  });
  test(! silent.length, 'i18n: a key or a spread only code can tell is no missing translation (got ' + silent + ')');
})();

// === Beside the review's cases ===
(function() {
  function found(text, re) {
    return diagHandler.handle(text, 'file:///tree/R.js').map(function(d) { return d.message; }).filter(function(m) { return re.test(m); });
  }
  var J = "foam.CLASS({ package: 'test.tree', name: 'R', ", GET = "javaCode: `void g() { getQzNope(); }` });";
  var java = {
    'methods with a spread': J + 'methods: [ ...foam.X ], ' + GET,
    'methods from code': J + 'methods: MS, ' + GET,
    'a method name from code': J + "methods: [ { name: SOME, javaCode: '' } ], " + GET,
    'javaImports from code': J + 'javaImports: IMPS, ' + GET,
    'javaExtends from code': J + 'javaExtends: SOME, ' + GET,
    'javaCode with ${}': J + 'javaCode: `${GETTERS}`, methods: [ { name: "f", javaCode: `getQzNope();` } ] });',
    'an anonymous class of a JDK class': J + "methods: [ { name: 'f', javaCode: `new Thread() { public void run() { getName(); } };` } ] });",
    'a pair name from code': J + "tableColumns: [ 'zz' ], properties: [ [ SOME, 1 ] ] });",
    'a mixin path from code': J + "tableColumns: [ 'zz' ], implements: [ { path: SOME } ] });",
    'a package from code': "foam.CLASS({ package: SOME, name: 'R', tableColumns: [ 'zz' ] });",
    'a refined class from code': "foam.CLASS({ package: 'test.tree', name: 'R', refines: SOME, tableColumns: [ 'zz' ] });",
    'a whole list from code': J + "tableColumns: [ 'zz' ], properties: SOME });",
    'constants with a spread': J + "tableColumns: [ 'zz' ], constants: { ...SOME } });"
  };
  var reported = Object.keys(java).filter(function(k) { return found(java[k], /not found on|does not exist/).length; });
  test(! reported.length, 'open: nor from Java members only code can tell (got ' + reported + ')');
  test(found(J + 'methods: [ function f() {} ], ' + GET, /not found on/).length === 1, 'open: written members leave getters checked');
  test(! found(J + 'css: `<<row-${N} { margin: 0; }` });', /Unused CSS/).length, 'css: <<row-${x} is a name only code can tell');
  test(! found("foam.SCRIPT({ package: 't', name: 'S1', code: function() {} });\nfoam.SCRIPT({ package: 't', name: 'S2', requires: [ 't.S1' ], code: function() {} });", /Unknown class/).length,
    'script: requires: may name a script of the same unsaved file');
  test(found(J + "requires: [ 'foam.net.web.HTTPRequestScript' ] });", /Unknown class/).length === 1, 'class: requires: may not name a script');
  var i18n = foam.parse.lsp.handlers.I18nHandler.create({ index: index });
  i18n.targetLanguages = [ 'fr' ];
  var ways = { 'fr: HI': 0, '...COMMON': 0, "fr: 'Salut'": 0, "fr: ''": 0, 'fr: null': 0, "de: 'Hallo'": 1 };
  var wrong = Object.keys(ways).filter(function(w) {
    var text = "foam.CLASS({ name: 'M', messages: [ { name: 'A', message: 'a', messageMap: { " + w + " } } ] });";
    return i18n.scanMissingLanguages_('file:///tree/M.js', text).length !== ways[w] ||
      i18n.missingLanguagesFor_('file:///tree/M.js', text, 'A', [ 'fr' ]).length !== ways[w];
  });
  test(! wrong.length, 'i18n: the hint and the translate action agree on what is missing (got ' + wrong + ')');
  // A file a pom lists, as an editor has it while a class name is typed.
  var file = index.getFilePath('foam.u2.ActionView'), kept = [ index.declIndex_, index.declFiles_ ];
  index.declIndex_ = index.declFiles_ = null;
  diagHandler.handle(J + "requires: [ 'zz.Nope' ] });", 'file://' + file);
  test(! index.declFiles_, 'class: an unknown requires: does not read every source file');
  index.declIndex_ = kept[0]; index.declFiles_ = kept[1];
})();

// An import written with its type, on a class FOAM did not load.
(function() {
  var src = "foam.CLASS({\n  package: 'test.imp', name: 'Typed',\n  imports: [ 'foam.core.auth.AuthService auth?' ],\n" +
    "  properties: [ { name: 'can', expression: function(auth) { return !! auth; } } ],\n" +
    "  methods: [ function f() { this.auth; } ]\n});";
  test(! diagHandler.handle(src).some(function(d) { return d.message.indexOf("'auth' does not exist") !== -1; }),
    'a typed import is a name an expression may take');
  var data = semanticHandler.handle(src).data, line = 0, column = 0, found = false;
  for ( var i = 0 ; i < data.length ; i += 5 ) {
    column = data[i] ? data[i + 1] : column + data[i + 1];
    line += data[i];
    if ( line === 4 && column === src.split('\n')[4].indexOf('auth') && data[i + 2] === 4 && data[i + 4] === 2 ) found = true;
  }
  test(found, 'this.<typed import> is coloured as an import');
})();
