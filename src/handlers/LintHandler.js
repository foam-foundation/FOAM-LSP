/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// foam/lint, also the MCP tool foam_lint and bin/lint-cli.js. The checks, severities and
// scope rules: docs/lint.md. A check's input files are in CHECK_INPUTS. It has no
// featureConfig: it runs only when asked.

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'LintHandler',

  documentation: `Registration-completeness lint — cross-file checks the
    per-file diagnostics cannot see: a Rule whose ruleGroup is defined
    nowhere (the rule never runs; the only sign is a startup log line), a StrategyReference pointing at a
    missing class, strategy implementors with no StrategyReference entry
    (invisible in the Rule-creation UI), and POM membership (delegates to
    PomValidator). Serves the custom foam/lint request. Never uses reference
    search — jrl cross-referencing goes through JrlLoader + FoamIndex only.
    Checks degrade gracefully: without 'index' the strategy-ref implementor
    direction (Direction B) is skipped, and without 'pomValidator'
    pom-membership returns no findings.`,

  requires: [
    'foam.parse.lsp.FoamIndex',
    'foam.parse.lsp.JrlLoader',
    'foam.parse.lsp.FileClassifier',
    'foam.parse.lsp.handlers.JavaBlockValidator',
    'foam.parse.lsp.handlers.JrlHandler',
    'foam.parse.lsp.handlers.TypingChecker'
  ],

  constants: {
    // Canonical list lives in ../lintChecks.js — shared with the MCP
    // foam_lint schema so a new check registers on both surfaces at once.
    ALL_CHECKS: require('../lintChecks'),
    // A journal this big is data a server wrote, not a seed someone edits.
    MAX_JOURNAL_SIZE: 2 * 1024 * 1024,
    DEFAULT_STRATEGY_TARGETS: [ 'foam.core.ruler.RuleAction' ],
    IGNORE_MARKER: 'foam-lint-ignore: strategy-ref',
    // The files each check reads. A finding can sit in a file the change
    // never touched: rename a group in ruleGroups.jrl and the error lands on
    // the rules.jrl that names it. So a 'paths' scope keeps every finding of
    // a check once one of that check's inputs is among the paths.
    // pom-membership has no entry: every pom.js feeds every orphan finding,
    // so adding a class with its pom entry would report all orphans in the
    // tree. Its findings stay limited to the touched files.
    CHECK_INPUTS: {
      'rule-group':     [ 'rules.jrl', 'ruleGroups.jrl' ],
      'strategy-ref':   [ 'strategyReferences.jrl' ]
    },
    // A journal row may leave "class" out: the DAO the journal feeds then
    // reads it as that DAO's `of`. foam3's src/foam/core/grant/strategyReferences.jrl
    // has 9 such rows, and several ruleGroups.jrl files have no "class" at
    // all. The DAOs: strategyDAO (src/foam/strategy/services.jrl) and
    // ruleGroupDAO (src/foam/core/ruler/services.jrl).
    JOURNAL_OF: {
      'ruleGroups.jrl':         'foam.core.ruler.RuleGroup',
      'strategyReferences.jrl': 'foam.strategy.StrategyReference'
    }
  },

  properties: [
    { name: 'index' },
    { name: 'pomValidator' },
    {
      name: 'loader',
      factory: function() { return this.JrlLoader.create(); }
    },
    {
      // The workspace root the LSP was started on, resolved the way
      // findWorkspaceJrlFiles_ resolves the journals it returns, so
      // root-relative comparisons hold when the root is a symlink.
      name: 'root',
      factory: function() {
        var root = globalThis.__foamLSPRoots__.project;
        try { return require('fs').realpathSync(root); } catch (e) { return root; }
      }
    }
  ],

  methods: [
    function projectFiles_(ext, opt_paths, opt_foam3) {
      /**
       * The files a per-file check reads: the given paths with this
       * extension (a --diff run), else every such file under the root. The
       * foam3 a project builds with is not the project's: its files are left
       * out unless foam3 is the root itself, or `opt_foam3` keeps those among
       * the given paths.
       */
      var path = require('path'), fs = require('fs'), self = this;
      var foam3 = globalThis.__foamLSPRoots__ && globalThis.__foamLSPRoots__.foam3;
      var own = function(f) {
        return ! foam3 || path.resolve(foam3) === path.resolve(self.root) || f.indexOf(path.resolve(foam3) + path.sep) !== 0;
      };
      if ( opt_paths ) {
        return opt_paths.map(function(p) { return path.resolve(self.root, p); }).filter(function(f) {
          return f.slice(-ext.length) === ext && ( opt_foam3 || own(f) ) && fs.existsSync(f);
        });
      }
      if ( ext === '.jrl' ) return ( this.index || this.FoamIndex.create() ).findWorkspaceJrlFiles_(this.root).filter(own);
      var out = [];
      var walk = function(d) {
        var es;
        try { es = fs.readdirSync(d, { withFileTypes: true }); }
        catch (e) { require('../logError').logLspError('lint: read dir ' + d, e); return; }
        es.forEach(function(x) {
          var f = path.join(d, x.name);
          if ( x.isDirectory() ) { if ( x.name[0] !== '.' && x.name !== 'node_modules' && x.name !== 'build' && own(f) ) walk(f); }
          else if ( x.name.slice(-ext.length) === ext ) out.push(f);
        });
      };
      walk(this.root);
      return out;
    },

    function eachModel_(opt_paths, f, opt_foam3) {
      /** Calls f(model, text, file) for every model of the files projectFiles_ gives. */
      var fs = require('fs');
      var classifier = this.FileClassifier.create();
      var read       = require('../../lib/read/models').read;
      this.projectFiles_('.js', opt_paths, opt_foam3).forEach(function(file) {
        var text;
        try { text = fs.readFileSync(file, 'utf8'); }
        catch (e) { require('../logError').logLspError('lint: read ' + file, e); return; }
        if ( classifier.classify('file://' + file, text) !== 'class' ) return;
        read(text).models.forEach(function(m) { f(m, text, file); });
      });
    },

    function checkTyping_(opt_paths) {
      /** TypingChecker's rules over the project's model files, as warnings. */
      var self = this, findings = [];
      var checker = this.TypingChecker.create({ index: this.index });
      this.eachModel_(opt_paths, function(m, text, file) {
        checker.check(m, text).forEach(function(f) {
          var r = checker.RULES[f.code];
          findings.push(self.finding_('typing', 'warn', file, text.slice(0, f.start).split('\n').length,
            r.message.replace('%s', f.name),
            f.fixes.length > 1 ? checker.NUMBER_FIX : f.fixes.length ? f.fixes[0].title.replace(/ \(from its value\)$/, '') : r.fix));
        });
      });
      return findings;
    },

    function checkJavaNames_(opt_paths) {
      /** JavaBlockValidator's build errors and unimported names over the project's model files. */
      var self = this, findings = [];
      var checker = this.JavaBlockValidator.create({ index: this.index || this.FoamIndex.create() });
      this.eachModel_(opt_paths, function(m, text, file) {
        if ( m.type_ === 'LIB' ) return;
        checker.buildErrors(m, text).concat(checker.unimported(m, text, file)).forEach(function(e) {
          findings.push(self.finding_('java-names', 'error', file, text.slice(0, e.start).split('\n').length, e.message, e.fix));
        });
      }, true);   // a foam3 file that was changed breaks the project's build as well
      return findings;
    },

    function checkJournalRows_(opt_paths) {
      /**
       * JrlHandler's journal diagnostics (the jrl-* codes), as findings: an
       * error where the row is lost, a warning otherwise.
       */
      var fs = require('fs');
      var self = this, findings = [];
      var jrl = this.JrlHandler.create({ index: this.index || this.FoamIndex.create() });
      jrl.buildJournalClassMap();
      this.projectFiles_('.jrl', opt_paths).forEach(function(file) {
        var text;
        try { text = fs.readFileSync(file, 'utf8'); }
        catch (e) { require('../logError').logLspError('lint: read ' + file, e); return; }
        if ( text.length > self.MAX_JOURNAL_SIZE ) return;
        jrl.handleDiagnostics(text, 'file://' + file).forEach(function(d) {
          if ( ! /^jrl-/.test(d.code || '') ) return;
          findings.push(self.finding_('journal-rows', d.severity === 1 ? 'error' : 'warn', file,
            d.range.start.line + 1, d.message));
        });
      });
      return findings;
    },

    function findJrlFiles_(basenames) {
      /** The workspace's journals with any of these exact basenames:
          { basename: [absolute paths] }, every name present. The walk is
          FoamIndex.findWorkspaceJrlFiles_, the one the usage indexes use, so
          lint and the index agree on which journals exist. */
      var path = require('path');
      var out = {};
      for ( var b = 0 ; b < basenames.length ; b++ ) out[basenames[b]] = [];
      var walker = this.index || this.FoamIndex.create();
      var all = walker.findWorkspaceJrlFiles_(this.root);
      for ( var i = 0 ; i < all.length ; i++ ) {
        var base = path.basename(all[i]);
        if ( out.hasOwnProperty(base) ) out[base].push(all[i]);
      }
      return out;
    },

    function yield_() {
      /** Lets the server answer queued requests (hover, completion) before
          the next chunk of lint work runs. */
      return new Promise(function(resolve) { setImmediate(resolve); });
    },

    function loadEntries_(filePath) {
      /** The journal's entries as [ { obj, line } ], line 0-based where the
          entry starts (JrlLoader.loadStringWithLines). */
      var text;
      try { text = require('fs').readFileSync(filePath, 'utf8'); }
      catch (e) { require('../logError').logLspError('lint: read ' + filePath, e); return []; }
      return this.loader.loadStringWithLines(text);
    },

    function rowClass_(filePath, obj) {
      /** The class a journal row is read as: its own "class", or the `of` of
          the DAO its journal feeds when the row leaves "class" out. */
      return obj['class'] || this.JOURNAL_OF[require('path').basename(filePath)];
    },

    function underSrc_(filePath) {
      /** True when a src/ directory sits between root and filePath. Tested on
          the root-relative path: a checkout under ~/src/ would otherwise put
          every file under /src/. */
      var path = require('path');
      return ( path.sep + path.relative(this.root, filePath) ).indexOf(path.sep + 'src' + path.sep) !== -1;
    },

    function finding_(check, severity, filePath, line, message, fix, subject) {
      var f = { check: check, severity: severity, path: filePath, line: line, message: message };
      if ( fix ) f.fix = fix;
      // The class a finding is about, when that class's file is not the
      // finding's own path. Non-enumerable: it serves the 'paths' scope only
      // and stays out of the JSON a client receives.
      if ( subject ) Object.defineProperty(f, 'subject_', { value: subject });
      return f;
    },

    function checkRuleGroups_(files) {
      var path = require('path');
      var self = this;
      var findings = [];
      files = files || this.findJrlFiles_(this.CHECK_INPUTS['rule-group']);

      // groupId → [defining files]
      var defs = {};
      var groupFiles = files['ruleGroups.jrl'];
      for ( var i = 0 ; i < groupFiles.length ; i++ ) {
        var groups = this.loader.loadFile(groupFiles[i]);
        for ( var j = 0 ; j < groups.length ; j++ ) {
          if ( this.rowClass_(groupFiles[i], groups[j]) !== 'foam.core.ruler.RuleGroup' ) continue;
          if ( groups[j].id == null ) continue;
          ( defs[groups[j].id] || (defs[groups[j].id] = []) ).push(groupFiles[i]);
        }
      }

      // Reachable = same dir as the rules.jrl, OR anywhere under
      // <root>/journals/, OR any src/ path below root; a group only defined
      // in a DIFFERENT deployment dir demotes the finding to a warn (not an
      // error).
      function reachable(defFile, ruleFile) {
        if ( path.dirname(defFile) === path.dirname(ruleFile) ) return true;
        if ( defFile.indexOf(path.join(self.root, 'journals') + path.sep) === 0 ) return true;
        return self.underSrc_(defFile);
      }

      // Every row, whatever its class: Rule subclasses (DUGRule,
      // PermissionedUserRule, ...) name a ruleGroup too. A row with no
      // ruleGroup takes 'default' and is skipped below.
      var ruleFiles = files['rules.jrl'];
      for ( var i = 0 ; i < ruleFiles.length ; i++ ) {
        var rules = this.loadEntries_(ruleFiles[i]);
        for ( var j = 0 ; j < rules.length ; j++ ) {
          var rule = rules[j].obj;
          if ( ! rule.ruleGroup ) continue;
          var defFiles = defs[rule.ruleGroup] || [];
          var line = rules[j].line + 1;
          if ( defFiles.length === 0 ) {
            findings.push(this.finding_('rule-group', 'error', ruleFiles[i], line,
              "rule '" + rule.id + "' references ruleGroup '" + rule.ruleGroup +
              "' — not defined in any ruleGroups.jrl (the rule never runs; the server only logs 'RuleGroup not found' at startup)",
              'add the group to ' + path.join(path.dirname(ruleFiles[i]), 'ruleGroups.jrl')));
          } else if ( ! defFiles.some(function(d) { return reachable(d, ruleFiles[i]); }) ) {
            findings.push(this.finding_('rule-group', 'warn', ruleFiles[i], line,
              "rule '" + rule.id + "' references ruleGroup '" + rule.ruleGroup +
              "' — only defined in other deployment dirs: " +
              defFiles.map(function(d) { return path.relative(self.root, path.dirname(d)); }).join(', '),
              'define the group beside the rule or in journals/'));
          }
        }
      }
      return findings;
    },

    function checkStrategyRefs_(strategyTargets, files) {
      var fs = require('fs');
      var path = require('path');
      var findings = [];
      var targets = ( strategyTargets && strategyTargets.length ) ?
        strategyTargets : this.DEFAULT_STRATEGY_TARGETS;
      files = files || this.findJrlFiles_(this.CHECK_INPUTS['strategy-ref']);

      // Collect all StrategyReference entries; Direction A along the way.
      var registered = {};
      var refFiles = files['strategyReferences.jrl'];
      for ( var i = 0 ; i < refFiles.length ; i++ ) {
        var refs = this.loadEntries_(refFiles[i]);
        for ( var j = 0 ; j < refs.length ; j++ ) {
          var ref = refs[j].obj;
          if ( this.rowClass_(refFiles[i], ref) !== 'foam.strategy.StrategyReference' ) continue;
          if ( ! ref.strategy ) continue;
          registered[ref.strategy] = true;
          if ( this.index && ! this.index.classExists(ref.strategy) ) {
            var flagGatedPath = this.index.getFilePath && this.index.getFilePath(ref.strategy);
            if ( flagGatedPath ) {
              findings.push(this.finding_('strategy-ref', 'warn', refFiles[i], refs[j].line + 1,
                "StrategyReference '" + (ref.id || '') + "' points at class '" + ref.strategy +
                "' — registered in a pom but flag-gated (not loaded under current flags)",
                'expected for test-only strategies; verify the flags if this should be a production class',
                ref.strategy));
            } else {
              findings.push(this.finding_('strategy-ref', 'error', refFiles[i], refs[j].line + 1,
                "StrategyReference '" + (ref.id || '') + "' points at class '" + ref.strategy +
                "' which does not exist in the index",
                'fix the class id or delete the stale entry',
                ref.strategy));
            }
          }
        }
      }

      // Direction B: implementors of each target with no entry.
      if ( ! this.index ) return findings;
      var srcRoot = path.join(this.root, 'src') + path.sep;
      for ( var t = 0 ; t < targets.length ; t++ ) {
        var impls = this.descendants_(targets[t]);
        for ( var k = 0 ; k < impls.length ; k++ ) {
          if ( registered[impls[k]] ) continue;
          var file = this.index.getFilePath(impls[k]);
          if ( ! file || file.indexOf(srcRoot) !== 0 ) continue;
          var text;
          try { text = fs.readFileSync(file, 'utf8'); }
          catch (e) { require('../logError').logLspError('lint: read ' + file, e); continue; }
          if ( text.indexOf(this.IGNORE_MARKER) !== -1 ) continue;
          findings.push(this.finding_('strategy-ref', 'warn', file,
            (this.index.getClassLine(impls[k]) || 0) + 1,
            "'" + impls[k] + "' implements " + targets[t] +
            " but has no StrategyReference entry — invisible in the Rule-creation UI" +
            " (intentional for jrl-only actions)",
            "add an entry to strategyReferences.jrl, or add '// " + this.IGNORE_MARKER + "' to the class file"));
        }
      }
      return findings;
    },

    function descendants_(targetId) {
      /** Every class that is, or extends, an implementor of the interface
          (or a subclass of the class) `targetId`. foam.core.om.CCOMRuleAction
          extends OMRuleAction, a direct RuleAction implementor: the direct
          lists alone never reached it. `seen` also stops an extends cycle. */
      var seen  = {};
      var out   = [];
      var queue = this.index.isInterface(targetId) ?
        this.index.getImplementors(targetId) :
        this.index.getSubclasses(targetId);
      while ( queue.length ) {
        var id = queue.shift();
        if ( seen[id] ) continue;
        seen[id] = true;
        out.push(id);
        var subs = this.index.getSubclasses(id);
        for ( var i = 0 ; i < subs.length ; i++ ) queue.push(subs[i]);
      }
      return out;
    },

    async function checkPomMembership_() {
      if ( ! this.pomValidator ) return [];
      var r = await this.pomValidator.validateAsync();
      var findings = [];
      for ( var i = 0 ; i < r.orphans.length ; i++ ) {
        findings.push(this.finding_('pom-membership', 'error', r.orphans[i], 1,
          'foam.CLASS file not listed in any pom.js — the class never compiles into a build',
          'add an entry to the nearest pom.js (copy a sibling entry for the flags)'));
      }
      for ( var i = 0 ; i < r.missing.length ; i++ ) {
        findings.push(this.finding_('pom-membership', 'error', r.missing[i], 1,
          'pom.js entry points at a file that does not exist',
          'remove the stale entry or restore the file'));
      }
      return findings;
    },

    function scopeToPaths_(findings, paths) {
      /** Findings a change to `paths` (root-relative or absolute) can have
          caused: those anchored in one of the paths; every finding of a
          check whose input file is among them; and a finding about a class
          whose file is among them (a deleted strategy class leaves its error
          on strategyReferences.jrl). */
      var path = require('path');
      var self = this;
      var keep = {}, basenames = {};
      var abs = paths.map(function(p) { return path.resolve(self.root, p); });
      for ( var i = 0 ; i < abs.length ; i++ ) {
        keep[abs[i]] = true;
        basenames[path.basename(abs[i])] = true;
      }
      function touched(check) {
        return ( self.CHECK_INPUTS[check] || [] ).some(function(b) { return basenames[b]; });
      }
      function subjectTouched(classId) {
        var tail = path.sep + classId.split('.').join(path.sep) + '.js';
        return abs.some(function(p) { return p.slice(-tail.length) === tail; });
      }
      return findings.filter(function(f) {
        return keep[f.path] || touched(f.check) || ( f.subject_ && subjectTouched(f.subject_) );
      });
    },

    async function lint(params) {
      params = params || {};
      var only   = params.scope === 'paths' && Array.isArray(params.paths) ? params.paths : null;
      var checks = ( params.checks && params.checks.length ) ? params.checks :
        this.ALL_CHECKS.DEFAULT.concat(only ? this.ALL_CHECKS.PATHS : []);
      var allChecks = this.ALL_CHECKS;
      var unknown = checks.filter(function(c) { return allChecks.indexOf(c) === -1; });
      if ( unknown.length ) {
        throw new Error('unknown check(s): ' + unknown.join(', ') + ' — valid: ' + this.ALL_CHECKS.join(', '));
      }

      // One workspace walk for every journal the selected checks read. Each
      // check below runs as its own chunk, with a yield between them so the
      // JSON-RPC loop keeps serving requests while a lint is in progress.
      var names = [];
      if ( checks.indexOf('rule-group') !== -1 )   names = names.concat(this.CHECK_INPUTS['rule-group']);
      if ( checks.indexOf('strategy-ref') !== -1 ) names = names.concat(this.CHECK_INPUTS['strategy-ref']);
      var files = names.length ? this.findJrlFiles_(names) : {};

      var findings = [];
      if ( checks.indexOf('pom-membership') !== -1 ) {
        findings = findings.concat(await this.checkPomMembership_());
      }
      if ( checks.indexOf('rule-group') !== -1 ) {
        await this.yield_();
        findings = findings.concat(this.checkRuleGroups_(files));
      }
      if ( checks.indexOf('strategy-ref') !== -1 ) {
        await this.yield_();
        findings = findings.concat(this.checkStrategyRefs_(params.strategyTargets, files));
      }

      // Per-file checks: a 'paths' run reads only those files.
      if ( checks.indexOf('typing') !== -1 ) {
        await this.yield_();
        findings = findings.concat(this.checkTyping_(only));
      }
      if ( checks.indexOf('journal-rows') !== -1 ) {
        await this.yield_();
        findings = findings.concat(this.checkJournalRows_(only));
      }
      if ( checks.indexOf('java-names') !== -1 ) {
        await this.yield_();
        findings = findings.concat(this.checkJavaNames_(only));
      }

      if ( only ) findings = this.scopeToPaths_(findings, only);
      return { findings: findings };
    }
  ]
});
