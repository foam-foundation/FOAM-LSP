/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// FOAM LSP Server — JSON-RPC over stdio.
// Started by LSPMaker.end() after all FOAM models are loaded.

// Per process, not per server: a daemon starts one server per client.
//
// start({ input, output, quit }) serves one client over any stream pair and returns {
// stop }, which clears its timers and hands the one FTypechecks watcher of the process to
// the next server. Request routing: docs/dispatch.md.

var headWatched = false;

// One inference client per process, shared by the servers that use it. When the last
// leaves, a run going on keeps the client until it ends.
var infer = null, inferUsers = 0;
function joinInfer_() {
  if ( infer && ! infer.stopped() ) infer.join();
  else {
    infer = require('../lib/infer/client')({ root: globalThis.__foamLSPRoots__.project, roots: globalThis.__foamLSPRoots__ });
    setImmediate(infer.start);
  }
  inferUsers++;
  return infer;
}
function leaveInfer_(binder) {
  if ( ! binder.infer ) return;
  binder.infer = null;
  if ( ! --inferUsers ) infer.leave();
}

// One FTypechecks watcher per process: the first server that wants one owns it,
// and when that server stops the next one in line takes it over.
var ftcLine = [];
function ftcNextTurn_() {
  if ( ftcLine.length && ! ftcLine[0].unwatch ) ftcLine[0].unwatch = ftcLine[0].watch();
}

function start(opts) {
  // One server per connection: stdio by default, or any stream pair (src/daemon.js
  // serves each socket client this way, sharing the booted index).
  opts = opts || {};
  var input  = opts.input  || process.stdin;
  var output = opts.output || process.stdout;
  var quit   = opts.quit   || function() { process.exit(0); };
  // Redirect console.log to stderr — stdout is JSON-RPC channel
  var origLog = console.log;
  console.log = function() { console.error.apply(console, arguments); };

  // Feature toggles. The real merge needs the client's initializationOptions
  // and the workspace root, neither of which exists until 'initialize' — so
  // handlers are built against an all-defaults config here and re-pointed at
  // the merged one there. By protocol the client sends 'initialize' first and
  // waits for the response, so the placeholder is normally never consulted;
  // it exists so a client that skips or reorders it fails OPEN (every feature
  // on) instead of dereferencing null.
  var FeatureConfig = require('./FeatureConfig');
  // EXPERIMENT: FTypechecks types file, written from this server's live FOAM.
  var FTypechecks = require('./FTypechecks');
  var ftc = null, ftcTurn = null;
  var featureConfig = FeatureConfig.load({});

  var index = globalThis.__foamLSPIndex__ || foam.parse.lsp.FoamIndex.create();
  if ( ! globalThis.__foamLSPIndex__ ) index.buildFileIndex();
  var fileModelCache = foam.parse.lsp.FileModelCache.create();

  var cssTokenResolver = foam.parse.lsp.CSSTokenResolver.create();
  cssTokenResolver.loadFromRegistry();
  cssTokenResolver.loadFromJournals();
  console.error('[LSP] ' + cssTokenResolver.getAllTokenNames().length + ' CSS tokens loaded.');

  // The one "is this a FOAM class file" answer, shared by every handler that
  // gates on it and by the request guards, so they cannot disagree and the
  // per-uri memo stays warm. Declared above its first reader for the reason
  // journalEntryIndex is: a `var` further down is hoisted but undefined here.
  var fileClassifier = foam.parse.lsp.FileClassifier.create();

  // One binder of each kind for every handler that asks what a name is.
  var nameResolver = foam.parse.lsp.NameResolver.create({ index: index, cache: fileModelCache });

  var completionHandler  = foam.parse.lsp.handlers.CompletionHandler.create({ fileClassifier: fileClassifier, index: index, cache: fileModelCache, cssTokenResolver: cssTokenResolver, resolver: nameResolver });
  var hoverHandler       = foam.parse.lsp.handlers.HoverHandler.create({ fileClassifier: fileClassifier, index: index, cache: fileModelCache, resolver: nameResolver, cssTokenResolver: cssTokenResolver });
  // Created before definitionHandler because that handler takes it: a `var`
  // declared further down is hoisted but still undefined here.
  var journalEntryIndex  = foam.parse.lsp.JournalEntryIndex.create({ index: index });
  var definitionHandler  = foam.parse.lsp.handlers.DefinitionHandler.create({ fileClassifier: fileClassifier, index: index, binder: nameResolver.binder, javaBinder: nameResolver.javaBinder, journalEntryIndex: journalEntryIndex });
  var i18nHandler        = foam.parse.lsp.handlers.I18nHandler.create({ index: index, cache: fileModelCache });
  // Translation provider: created here (server-start scope) so `provider` is
  // reachable from the 'initialize' case below, where config actually
  // arrives (the client's options are message-scoped, not available here).
  var provider = foam.parse.lsp.HttpChatProvider.create();
  i18nHandler.provider = provider;
  var diagnosticsHandler = foam.parse.lsp.handlers.DiagnosticsHandler.create({ fileClassifier: fileClassifier, index: index, cache: fileModelCache, cssTokenResolver: cssTokenResolver, i18nHandler: i18nHandler, featureConfig: featureConfig });
  var symbolHandler      = foam.parse.lsp.handlers.SymbolHandler.create({ fileClassifier: fileClassifier, cache: fileModelCache });
  var memberHandler      = foam.parse.lsp.handlers.MemberCompletionHandler.create({ fileClassifier: fileClassifier, index: index, cache: fileModelCache, resolver: nameResolver });

  var semanticTokenHandler = foam.parse.lsp.handlers.SemanticTokenHandler.create({ index: index, cache: fileModelCache, resolver: nameResolver, cssTokenResolver: cssTokenResolver });
  var referencesHandler = foam.parse.lsp.handlers.ReferencesHandler.create({ index: index, cache: fileModelCache, resolver: nameResolver });
  var documentHighlightHandler = foam.parse.lsp.handlers.DocumentHighlightHandler.create();
  var renameHandler = foam.parse.lsp.handlers.RenameHandler.create({ index: index });
  var jrlHandler = foam.parse.lsp.handlers.JrlHandler.create({
    index: index,
    journalEntryIndex: journalEntryIndex
  });
  jrlHandler.buildJournalClassMap();
  // The scan answers with the open file's handler, so both report the same.
  var workspaceAnalyzer = foam.parse.lsp.handlers.WorkspaceAnalyzer.create({ index: index, diagnosticsHandler: diagnosticsHandler });
  // Client capabilities for textDocument/diagnostic answers, set at initialize.
  var pullDiagCaps = null;

  var signatureHelpHandler   = foam.parse.lsp.handlers.SignatureHelpHandler.create({ index: index, cache: fileModelCache, resolver: nameResolver });
  var foldingRangeHandler    = foam.parse.lsp.handlers.FoldingRangeHandler.create();
  var codeActionHandler      = foam.parse.lsp.handlers.CodeActionHandler.create({ index: index, cssTokenResolver: cssTokenResolver, i18nHandler: i18nHandler, featureConfig: featureConfig, cache: fileModelCache, typingChecker: diagnosticsHandler.typingChecker });
  var codeLensHandler        = foam.parse.lsp.handlers.CodeLensHandler.create({ fileClassifier: fileClassifier, index: index, cache: fileModelCache, i18nHandler: i18nHandler, featureConfig: featureConfig });
  var inlayHintHandler       = foam.parse.lsp.handlers.InlayHintHandler.create({ fileClassifier: fileClassifier, index: index, cache: fileModelCache });
  var workspaceSymbolHandler = foam.parse.lsp.handlers.WorkspaceSymbolHandler.create({ index: index });
  var typeHierarchyHandler   = foam.parse.lsp.handlers.TypeHierarchyHandler.create({ index: index, cache: fileModelCache });
  var implementationHandler  = foam.parse.lsp.handlers.ImplementationHandler.create({ index: index, cache: fileModelCache });
  var typeDefinitionHandler  = foam.parse.lsp.handlers.TypeDefinitionHandler.create({ index: index, cache: fileModelCache, resolver: nameResolver });
  var callHierarchyHandler   = foam.parse.lsp.handlers.CallHierarchyHandler.create({ index: index, cache: fileModelCache, references: referencesHandler.references });
  var pomValidator           = foam.parse.lsp.handlers.PomValidator.create({ index: index });
  diagnosticsHandler.pomValidator = pomValidator;
  // No featureConfig: scaffolding has no toggle. It only ever runs because
  // the user explicitly invoked the command, so there is nothing to suppress
  // — unlike the lenses/diagnostics, which the server offers unasked.
  var scaffoldHandler        = foam.parse.lsp.handlers.ScaffoldHandler.create();
  var documentColorHandler   = foam.parse.lsp.handlers.DocumentColorHandler.create({ fileClassifier: fileClassifier, index: index, cssTokenResolver: cssTokenResolver, cache: fileModelCache });
  var documentLinkHandler    = foam.parse.lsp.handlers.DocumentLinkHandler.create({ fileClassifier: fileClassifier, index: index, jrlGrammar: jrlHandler.jrlGrammar });
  // No featureConfig either: foam/lint only runs when a client asks for it.
  var lintHandler            = foam.parse.lsp.handlers.LintHandler.create({ index: index, pomValidator: pomValidator });

  var journalValuesHandler   = foam.parse.lsp.handlers.JournalValuesHandler.create({ index: index });

  var documents = {};
  referencesHandler.references.openTexts = function() {
    var open = new Map();
    for ( var u in documents ) {
      // By real path, as the files searched are named.
      open.set(require('../lib/files').realPath(uriToPath_(u)), documents[u].text);
    }
    return open;
  };
  var rawBuffer = Buffer.alloc(0);

  // === JSON-RPC over stdio ===
  // Use raw Buffer (not string) because Content-Length is in bytes,
  // and multi-byte UTF-8 characters cause string.length !== byte length.

  input.on('data', function(chunk) {
    rawBuffer = Buffer.concat([rawBuffer, chunk]);
    processBuffer();
  });

  // Exit when the client closes our stdin — otherwise a dead parent leaves
  // this process orphaned forever (and writes to its closed pipes EPIPE).
  input.on('end', function() {
    quit();
  });

  // --- git watch (opt-in) ---------------------------------------------------
  // The registry reflects the boot-time checkout. A branch switch rewrites
  // files wholesale with no didSave, so answers silently go stale. When the
  // client sets FOAM_LSP_EXIT_ON_HEAD_CHANGE (the MCP wrapper does — it
  // reboots us lazily on the next tool call), exit as soon as git moves files
  // in a watched repo (src/gitWatch.js; a plain commit does not). Editors don't
  // set it: a didSave-driven refresh plus a visible restart is better UX than a
  // surprise server exit.
  var fs_   = require('fs');
  var path_ = require('path');

  if ( process.env.FOAM_LSP_EXIT_ON_HEAD_CHANGE && ! headWatched ) {
    headWatched = true;
    // Watch the project repo and its foam3; they are one directory when the
    // project is foam3 itself.
    var roots = globalThis.__foamLSPRoots__;
    var movedSince = require('./gitWatch')([ roots.project, roots.foam3 ].
      filter(function(p, i, a) { return a.indexOf(p) === i; }));
    setInterval(function() {
      var moved = movedSince();
      if ( moved ) {
        console.error('[LSP] git moved files (' + moved + ') — exiting so the client boots a fresh index');
        process.exit(0);
      }
    }, Math.max(1000, Number(process.env.FOAM_LSP_HEAD_POLL_MS) || 10000)).unref();
  }

  // LSP spec: initialize.processId is the client's pid; the server should
  // exit when that process dies. Covers parents killed with SIGKILL, where
  // stdin 'end' may never be observed before the next write EPIPEs.
  var clientWatchTimer = null;
  function watchClientProcess(pid) {
    if ( typeof pid !== 'number' ) return;
    clientWatchTimer = setInterval(function() {
      try {
        process.kill(pid, 0);
      } catch (e) {
        clearInterval(clientWatchTimer);
        quit();
      }
    }, 30000);
    clientWatchTimer.unref();
  }

  function processBuffer() {
    while ( true ) {
      var headerEnd = rawBuffer.indexOf('\r\n\r\n');
      if ( headerEnd === -1 ) return;

      var header = rawBuffer.slice(0, headerEnd).toString('utf8');
      var match = header.match(/Content-Length:\s*(\d+)/i);
      if ( ! match ) { rawBuffer = rawBuffer.slice(headerEnd + 4); continue; }

      var contentLength = parseInt(match[1]);
      var bodyStart = headerEnd + 4;

      if ( rawBuffer.length < bodyStart + contentLength ) return;

      var body = rawBuffer.slice(bodyStart, bodyStart + contentLength).toString('utf8');
      rawBuffer = rawBuffer.slice(bodyStart + contentLength);

      try {
        handleMessage(JSON.parse(body));
      } catch (e) {
        console.error('FOAM LSP parse error:', e);
      }
    }
  }

  function send(msg) {
    var json = JSON.stringify(msg);
    var out = 'Content-Length: ' + Buffer.byteLength(json) + '\r\n\r\n' + json;
    if ( ! output.destroyed ) output.write(out);
  }

  function respond(id, result) {
    send({ jsonrpc: '2.0', id: id, result: result });
  }

  function respondError(id, code, message) {
    send({ jsonrpc: '2.0', id: id, error: { code: code, message: message } });
  }

  // A request whose handler threw. An editor gets the empty answer; a client
  // that set initializationOptions.errorsAsErrors (the MCP bridge) gets the
  // error, since it would print an empty answer as "No results". So does any
  // client when the handler refused with something the user has to know (`refusal`).
  var errorsAsErrors = false;
  function failed(id, what, e, empty) {
    console.error('[LSP] ' + what + ' error:', e.message);
    // LSP's RequestFailed: editors show its message.
    if ( e.refusal ) respondError(id, -32803, e.message);
    else if ( errorsAsErrors ) respondError(id, -32603, what + ' failed: ' + e.message);
    else respond(id, empty);
  }

  function notify(method, params) {
    send({ jsonrpc: '2.0', method: method, params: params });
  }

  // === Outbound server -> client requests (workspace/applyEdit) ===
  // Every other message this server sends is either a response to the client
  // or a notification; applyEdit is the one place the server asks the client
  // for something and needs the answer back. Ids start high so they can never
  // collide with a client-issued id, and handleMessage settles the promise
  // when the matching response arrives.
  var outboundId = 1000000;
  var pendingOutbound = {};
  function request(method, params) {
    return new Promise(function(resolve, reject) {
      var id = outboundId++;
      pendingOutbound[id] = { resolve: resolve, reject: reject };
      send({ jsonrpc: '2.0', id: id, method: method, params: params });
    });
  }

  function throwIfDeclined_(applyResult) {
    // The client answers an applyEdit it declined with applied:false rather
    // than an error response, so a refusal has to be checked for explicitly —
    // otherwise it reads as success and the user is told nothing while the
    // file stayed unchanged. Shared by every executeCommand that applies an
    // edit, so all of them report a refusal the same way.
    if ( applyResult && applyResult.applied === false ) {
      throw new Error('the editor did not apply the edit' +
        ( applyResult.failureReason ? ' (' + applyResult.failureReason + ')' : '' ));
    }
  }

  function locationOf(info) {
    var at = { line: info.line, character: info.character };
    return { uri: info.uri, range: { start: at, end: at } };
  }

  function byNameResult(info, op) {
    // Name-addressed lookup by resolved class id (not cursor position) — the
    // engine behind foam/byName. info = { classId, memberName?, uri, line,
    // character, kind }. Returns the same shapes the cursor-driven LSP methods
    // return, so the MCP reuses one set of shapers for both addressing modes.
    var classId = info.classId;
    // Of a class only a .java file declares, the index knows the place and the super
    // and subtypes; any other lookup stays unresolved, since an empty answer would read
    // as one. The definition lists every java class of that name, so a name two of them
    // share has no one hierarchy.
    if ( info.refines ) {
      if ( op === 'definition' || op === 'typeDefinition' ) return [ locationOf(info) ];
      return { unresolved: classId + ' is a refinement, so only its definition is known: ask for ' + info.refines };
    }
    // Permissions and calls are read off the live class.
    if ( ( op === 'permissions' || op === 'callHierarchy' ) && ! info.javaOnly && ! index.getClass(classId) ) {
      return { unresolved: classId + ( index.classExists(classId) ? ' is no class that FOAM built' : ' is not loaded in this server' ) + ', so it has no ' + op };
    }
    if ( info.javaOnly ) {
      if ( op === 'definition' || op === 'typeDefinition' ) return ( info.all || info.javaOnly ).map(locationOf);
      if ( info.javaOnly.length > 1 || ( op !== 'implementation' && op !== 'typeHierarchy' ) ) return null;
    }
    switch ( op ) {
      case 'definition':
        return ( info.all || [ info ] ).map(locationOf);
      case 'hover': {
        // buildMethodHover_ returns a raw markdown string (wrap it);
        // buildClassHover already returns a { contents: {...} } hover (pass
        // it through). Don't double-wrap.
        //
        // Any member name is tried here, not only kind 6. Gated on methods,
        // a property fell past every branch to buildClassHover, so asking
        // about one property answered with the whole class — 34 properties
        // for User, with the asked-for one somewhere inside. The cursor path
        // has always answered from getPropertyDoc; this is the same call.
        // Each lookup below identifies its own axiom kind and returns null
        // otherwise, so the order is a preference, not a gate: an action or
        // an enum member still reaches buildClassHover as before.
        if ( info.memberName && ! index.getClass(classId) ) return hoverHandler.buildDeclaredHover(classId, info.memberName);
        if ( info.memberName ) {
          var propMd = index.getPropertyDoc(classId, info.memberName) || index.getConstantDoc(classId, info.memberName);
          if ( propMd ) return { contents: { kind: 'markdown', value: propMd } };

          var cls = index.getClass(classId);
          var methodAxiom = null;
          if ( cls ) {
            try {
              var ms = cls.getAxiomsByClass(foam.lang.Method);
              for ( var i = 0 ; i < ms.length ; i++ ) {
                if ( ms[i].name === info.memberName ) { methodAxiom = ms[i]; break; }
              }
            } catch (e) {}
          }
          if ( methodAxiom ) {
            var mmd = hoverHandler.buildMethodHover_(methodAxiom, classId);
            return mmd ? { contents: { kind: 'markdown', value: mmd } } : null;
          }
          // Java-only method (no FOAM axiom): hover from its parsed signature.
          var jms = index.getJavaMethods(classId);
          for ( var ji = 0 ; ji < jms.length ; ji++ ) {
            if ( jms[ji].name === info.memberName ) {
              var jv = '```java\n' + ( jms[ji].sig || jms[ji].name ) + '\n```';
              if ( jms[ji].doc ) jv += '\n\n' + jms[ji].doc;
              return { contents: { kind: 'markdown', value: jv } };
            }
          }
        }
        return hoverHandler.buildClassHover(classId);
      }
      case 'references': {
        return referencesHandler.referencesFor({ id: classId, member: info.memberName }, { includeDeclaration: false, unsure: true });
      }
      case 'typeDefinition': {
        // Distinct from 'definition': for a property member, jump to the
        // PROPERTY'S CLASS (e.g. foam.lang.EMail), not to where the property
        // is declared. Mirrors TypeDefinitionHandler's cursor-position
        // Case B (`handlers/TypeDefinitionHandler.js`). No memberName, or a
        // memberName that isn't a Property axiom, falls back to 'definition'.
        if ( info.memberName ) {
          var tdCls = index.getClass(classId);
          var tdProp = tdCls ? tdCls.getAxiomByName(info.memberName) : null;
          if ( tdProp && foam.lang.Property.isInstance(tdProp) ) {
            var tdPropClassId = tdProp.cls_ && tdProp.cls_.id;
            var tdLoc = tdPropClassId ? typeDefinitionHandler.location_(tdPropClassId) : null;
            if ( tdLoc ) return [ tdLoc ];
          }
        }
        return byNameResult(info, 'definition');
      }
      case 'implementation':
        return implementationHandler.locationsForClassId(classId);
      case 'typeHierarchy': {
        // Not itemFor_: a class with no known file (one `proxy: true` makes) has subtypes too.
        var item = { data: { classId: classId } };
        return { supertypes: typeHierarchyHandler.supertypes(item), subtypes: typeHierarchyHandler.subtypes(item) };
      }
      case 'callHierarchy': {
        if ( ! info.memberName ) return { incoming: [], outgoing: [] };
        var chItem = callHierarchyHandler.itemFor_(classId, info.memberName);
        return Promise.all([ callHierarchyHandler.incomingCalls(chItem), callHierarchyHandler.outgoingCalls(chItem) ])
          .then(function(both) { return { incoming: both[0], outgoing: both[1] }; });
      }
      case 'permissions': {
        // Not an LSP shape: the MCP foam_permissions tool is the only
        // reader. Class.member keeps only that member's rows; resolveSymbol
        // knows properties and actions, not sections, so no section row can
        // match one.
        var surface = index.getPermissionSurface(classId);
        if ( ! surface || ! info.memberName ) return surface;
        var only = function(row) { return row.name === info.memberName; };
        return { classId: classId, member: info.memberName, sections: [],
          properties: surface.properties.filter(only),
          actions:    surface.actions.filter(only) };
      }
      default:
        return null;
    }
  }

  function isClassDoc(uri, doc) {
    // Request-guard predicate: the doc exists and classifies as a FOAM
    // class file — through the same shared classifier the push lanes use,
    // so guards and lanes cannot drift apart.
    return !! doc && fileClassifier.classify(uri, doc.text) === 'class';
  }

  function isJavaDoc(uri, doc) {
    return !! doc && /\.java$/.test(uri);
  }

  function isJrlFile(uri) {
    return uri && uri.endsWith('.jrl');
  }

  function pushDiagnostics(uri, text) {
    notify('textDocument/publishDiagnostics', {
      uri: uri,
      diagnostics: diagnosticsHandler.handle(text, uri)
    });
  }

  function pushJrlDiagnostics(uri, text) {
    try {
      notify('textDocument/publishDiagnostics', {
        uri: uri,
        diagnostics: jrlHandler.handleDiagnostics(text, uri)
      });
    } catch (e) {
      console.error('[LSP] JRL diagnostics error:', e.message);
    }
  }

  function reindexFile(uri) {
    /**
     * Re-evaluate a FOAM source file into the live registry so that
     * changes (new/removed/renamed properties on a class) are picked up
     * without restarting the LSP. Triggered on save — not on every
     * keystroke, since mid-edit text is often syntactically broken.
     *
     * Steps:
     *   1. Run the file text in a context that calls the real foam.CLASS /
     *      foam.ENUM / foam.INTERFACE, which re-registers (or refines) the
     *      classes in the global foam.__context__.__cache__ registry.
     *   2. Invalidate any FoamIndex caches keyed on classes defined in the
     *      file so subsequent queries rebuild from the fresh axioms.
     *   3. Re-push diagnostics for this file AND every open JRL — JRL
     *      validates property/class names against the live registry, so a
     *      newly-added property here should immediately clear matching
     *      "Unknown property" warnings in any open .jrl file.
     */
    var doc = documents[uri];
    if ( ! doc ) return;

    // POM saves don't go through the foam.CLASS reindex path. Drop the cached
    // entry positions for this pom so class→pom navigation reflects the edit
    // on the next request. Asked of the classifier, like every other kind
    // question here — asking the URI here and the classifier below split on a
    // pom.js whose foam.POM( was broken mid-edit, invalidating the cache but
    // never re-pushing the diagnostics.
    var savedKind = fileClassifier.classify(uri, doc.text);
    // Its last class is gone (deleted, commented out): that is a class save too.
    if ( savedKind === 'other' && index.hasClassesFrom(uriToPath_(uri)) ) savedKind = 'class';
    if ( savedKind === 'pom' && typeof index.invalidatePomCache === 'function' ) {
      var pomPath = uriToPath_(uri);
      if ( pomPath ) index.invalidatePomCache(pomPath);
    }

    if ( definitionHandler.binder.infer && savedKind === 'class' ) definitionHandler.binder.infer.changed(uriToPath_(uri));

    // The class→file map is built from the POMs once at boot. Index the saved
    // file (or every file a saved pom names) so a class added after boot
    // resolves in go-to-definition and name lookups without a restart.
    if ( savedKind === 'class' || savedKind === 'pom' ) {
      try {
        index.reindexPath(uriToPath_(uri), savedKind);
      } catch ( e ) {
        console.error('[LSP] file map reindex failed for ' + uri + ': ' +
          e.message);
      }
    }

    var changedClassIds = [];
    if ( savedKind === 'class' ) {
      var models = index.runModels_(doc.text);

      // Re-register the classes via real foam.CLASS; foam.CLASS records
      // foam.sourceFile as the class's source file.
      var sourcePath;
      try { sourcePath = uriToPath_(uri); }
      catch ( e ) { require('./logError').logLspError('reindex: source path of ' + uri, e); }
      // The classes this file defines, or did, feed the targeted re-analyze pass below.
      changedClassIds = index.reregisterModels(models, sourcePath);
      for ( var i = 0 ; i < models.length ; i++ ) {
        var classId = fileModelCache.getClassId(models[i]);
        if ( classId ) changedClassIds.push(classId);
      }
    }

    // EXPERIMENT: rewrite the FTypechecks types file first, so its hook,
    // which is waiting for it, gets it before the diagnostics work below.
    if ( ftc && savedKind === 'class' ) {
      var savedPath = uriToPath_(uri);
      if ( ftc.inSources(savedPath) ) ftc.write([savedPath]);
    }

    // Compute the dependency closure — files whose diagnostics could be
    // impacted by this change. Empty list for non-FOAM saves; JRLs only
    // affect the open-file loop below.
    var affectedPaths = changedClassIds.length > 0
      ? index.getAffectedFiles(changedClassIds)
      : [];
    var affectedPathsSet = {};
    affectedPaths.forEach(function(p) { affectedPathsSet[p] = true; });

    // Re-push diagnostics for the saved file itself, open JRLs (registry
    // mutation affects their class refs), and any open FOAM file that's in
    // the affected set. Untouched open files are left alone — FOAM's axiom
    // state didn't change relative to them.
    for ( var ouri in documents ) {
      var otext = documents[ouri].text;
      var rkind = fileClassifier.classify(ouri, otext);
      if ( ouri === uri ) {
        if ( rkind === 'jrl' ) pushJrlDiagnostics(ouri, otext);
        else if ( rkind === 'class' || rkind === 'pom' ) pushDiagnostics(ouri, otext);
        continue;
      }
      if ( rkind === 'jrl' ) {
        pushJrlDiagnostics(ouri, otext);
      } else if ( rkind === 'pom' ) {
        // An open pom is re-pushed on EVERY save, not gated on the affected
        // set: its diagnostics are disk checks (pom-file-missing resolves each
        // entry with existsSync), and the save that clears one is the save
        // CREATING a file the pom names — a file whose class the pom's own
        // axiom state knows nothing about, so getAffectedFiles can never
        // report it. Cost is one text parse plus one existsSync per entry.
        pushDiagnostics(ouri, otext);
      } else if ( rkind === 'class' ) {
        // Only re-diagnose if this file's path is in the affected set.
        var opath = uriToPath_(ouri);
        if ( opath && affectedPathsSet[opath] ) {
          pushDiagnostics(ouri, otext);
        }
      }
    }

    // Re-analyze closed-but-affected files so the Problems panel stays
    // coherent. Debounced so burst-saves coalesce.
    if ( affectedPaths.length > 0 ) {
      scheduleAffectedReanalyze(affectedPaths);
    }
  }

  function uriToPath_(uri) {
    return require('./uri').uriToPath(uri);
  }

  function isOpen_(path) {
    /** By path: an editor may percent-encode its uri. */
    return Object.keys(documents).some(function(u) {
      try { return uriToPath_(u) === path; } catch ( e ) { return false; }
    });
  }

  // EXPERIMENT: a FOAM file changed on disk (Claude Code's Edit tool, git, ...).
  // Take the disk text as the document's text and re-register it, as a save would.
  function reindexFromDisk_(file) {
    var text;
    try { text = fs_.readFileSync(file, 'utf8'); }
    catch ( e ) { require('./logError').logLspError('reindexFromDisk_: read ' + file, e); return; }
    var uri = 'file://' + file;
    var doc = documents[uri];
    if ( doc && doc.text === text && ftc.isCurrent(file) ) return;
    // Re-register from the disk text, then put an open document's own text
    // back: an editor's unsaved edits stay the document's text.
    documents[uri] = { text: text, version: doc ? doc.version + 1 : 0 };
    try { reindexFile(uri); }
    finally {
      if ( doc ) documents[uri] = doc; else delete documents[uri];
      // reindexFile pushed the disk text's diagnostics for this uri: push the
      // editor's own again, or they sit on the disk text's lines.
      if ( doc && doc.text !== text ) {
        var kind = fileClassifier.classify(uri, doc.text);
        if ( kind === 'jrl' ) pushJrlDiagnostics(uri, doc.text);
        else if ( kind === 'class' || kind === 'pom' ) pushDiagnostics(uri, doc.text);
      }
    }
  }

  // A file edited after the boot read it and before this server listens kept its
  // old text until its next save: list the files again and register what differs.
  // After 'initialized', so the start is not slower for it.
  function catchUpWithBoot_() {
    var before = globalThis.__foamLSPBootFiles__;
    if ( ! before ) return;
    globalThis.__foamLSPBootFiles__ = null;
    var manifest = require('../lib/manifest');
    manifest.manifest(globalThis.__foamLSPRoots__).then(function(now) {
      var changes = manifest.changes(before, now);
      if ( ! changes.length ) return;
      console.error('[LSP] ' + changes.length + ' files changed during the start');
      var registered = index.catchUp(changes);
      journalEntryIndex.invalidate();
      var checked = ftc ? registered.filter(ftc.inSources) : [];
      if ( checked.length ) ftc.write(checked);
      for ( var uri in documents ) {
        var text = documents[uri].text;
        var kind = fileClassifier.classify(uri, text);
        if ( kind === 'jrl' ) pushJrlDiagnostics(uri, text);
        else if ( kind === 'class' || kind === 'pom' ) pushDiagnostics(uri, text);
      }
    }).catch(function(e) { require('./logError').logLspError('catch up with the start', e); });
  }

  var affectedReanalyzeTimer_ = null, affectedReanalyzeTurn_ = null;
  var pendingAffectedPaths_ = new Set();
  var affectedScanned_ = 0, affectedWithIssues_ = 0;
  var affectedGoing_ = false, affectedAsked_ = [];   // ids of foam/affectedChecked requests
  function scheduleAffectedReanalyze(paths) {
    /**
     * Re-diagnoses the closed files in `paths`, one per event-loop turn, so that
     * requests are answered in between: a widely used class has about a thousand.
     * A save during the run waits its 500 ms and joins what is left.
     */
    paths.forEach(function(p) { pendingAffectedPaths_.add(p); });
    affectedGoing_ = true;
    clearTimeout(affectedReanalyzeTimer_);
    clearImmediate(affectedReanalyzeTurn_);
    function next() {
      var p = pendingAffectedPaths_.values().next().value, uri = 'file://' + p;
      if ( ! p ) {
        console.error('[LSP] affected reanalyze: ' + affectedScanned_ + ' scanned, ' + affectedWithIssues_ + ' with issues');
        affectedScanned_ = affectedWithIssues_ = 0;
        affectedGoing_ = false;
        affectedAsked_.splice(0).forEach(function(id) { respond(id, null); });
        return;
      }
      pendingAffectedPaths_.delete(p);
      // An open file got its diagnostics at the save, from the editor's text.
      if ( ! isOpen_(p) ) {
        try {
          var results = workspaceAnalyzer.analyzeFiles([ p ]);
          affectedScanned_    += results.filesScanned;
          affectedWithIssues_ += results.filesWithIssues;
          if ( results.fileResults[uri] ) notify('textDocument/publishDiagnostics', { uri: uri, diagnostics: results.fileResults[uri] });
        } catch ( e ) {
          require('./logError').logLspError('affected reanalyze of ' + p, e);
        }
      }
      affectedReanalyzeTurn_ = setImmediate(next);
    }
    affectedReanalyzeTimer_ = setTimeout(next, 500);
  }

  // === Message Dispatch ===

  // Per-request timing. Logs `[LSP] ⏱ <method> <ms>ms` for any request/
  // notification whose handler runs at least LSP_TIMING_MIN_MS. Override the
  // threshold with env LSP_TIMING_MS (set to 0 to log every message).
  var LSP_TIMING_MIN_MS = process.env.LSP_TIMING_MS !== undefined ?
    Number(process.env.LSP_TIMING_MS) : 5;

  // Document-scoped requests, as data rather than as twelve near-identical
  // cases. Each one is answered the same way: look up the open document,
  // answer the empty value if it is not a document this request applies to,
  // call one handler inside a try, and answer the empty value again on a
  // throw. Only four things actually differ between them — which handler to
  // call, whether the empty answer is [] or null, and whether the request
  // needs a FOAM class file or merely any open document, and whether a .java
  // file is answered too — so only those four are written per request. The shape itself is written once, in
  // answerDocRequest_. Adding a request of this kind is one row.
  //
  //   list:   true  -> the empty answer is a fresh [], otherwise null
  //   anyDoc: true  -> any open document will do; the default demands a class
  //   java: true    -> a .java file is answered too
  var DOC_REQUESTS = {
    'textDocument/documentSymbol':       { list: true,
      run: function(doc, p) { return symbolHandler.handle(doc.text, p.textDocument.uri); } },
    'textDocument/references':           { list: true,
      run: function(doc, p) { return referencesHandler.handle(doc.text, p.position, p.textDocument.uri, p.context); } },
    'textDocument/codeLens':             { list: true,
      run: function(doc, p) { return codeLensHandler.handle(doc.text, p.textDocument.uri); } },
    'textDocument/inlayHint':            { list: true,
      run: function(doc, p) { return inlayHintHandler.handle(doc.text, p.range, p.textDocument.uri); } },
    'textDocument/implementation':       { list: true,
      run: function(doc, p) { return implementationHandler.handle(doc.text, p.position, p.textDocument.uri); } },
    'textDocument/foldingRange':         { list: true, anyDoc: true,
      run: function(doc)    { return foldingRangeHandler.handle(doc.text); } },
    'textDocument/codeAction':           { list: true, anyDoc: true,
      run: function(doc, p) { return codeActionHandler.handle(doc.text, p.range, p.context, p.textDocument.uri); } },
    'textDocument/documentHighlight':    { list: true, anyDoc: true,
      run: function(doc, p) { return documentHighlightHandler.handle(doc.text, p.position); } },
    'textDocument/signatureHelp':        { java: true,
      run: function(doc, p) { return signatureHelpHandler.handle(doc.text, p.position, p.textDocument.uri); } },
    'textDocument/prepareRename':        {
      run: function(doc, p) { return renameHandler.prepare(doc.text, p.position); } },
    'textDocument/rename':               {
      run: function(doc, p) { return renameHandler.handle(doc.text, p.position, p.newName, documents); } },
    'textDocument/prepareTypeHierarchy': {
      run: function(doc, p) { return typeHierarchyHandler.prepare(doc.text, p.position, p.textDocument.uri); } },
    'textDocument/typeDefinition':       { java: true,
      run: function(doc, p) { return typeDefinitionHandler.handle(doc.text, p.position, p.textDocument.uri); } },
    'textDocument/prepareCallHierarchy': {
      run: function(doc, p) { return callHierarchyHandler.prepare(doc.text, p.position, p.textDocument.uri); } },
    'textDocument/documentColor':        { list: true,
      run: function(doc, p) { return documentColorHandler.handle(doc.text, p.textDocument.uri); } },
    'textDocument/colorPresentation':    { list: true,
      run: function(doc, p) { return documentColorHandler.presentations(doc.text, p); } },
    // anyDoc because links are offered in journals too, and the class-file
    // guard would refuse every .jrl. The handler classifies the document
    // itself and answers [] for anything that is neither.
    'textDocument/documentLink':         { list: true, anyDoc: true,
      run: function(doc, p) { return documentLinkHandler.handle(doc.text, p.textDocument.uri); } }
  };

  function answerDocRequest_(method, route, params, id) {
    var uri = params.textDocument.uri;
    var doc = documents[uri];
    // A fresh [] per call: the answer is handed to respond() and serialised,
    // but one shared array reachable from twelve routes is a mutation waiting
    // to happen.
    var empty = route.list ? [] : null;

    if ( ! ( route.anyDoc ? !! doc : isClassDoc(uri, doc) || route.java && isJavaDoc(uri, doc) ) ) { respond(id, empty); return; }
    var routeFailed = function(e) { failed(id, method.split('/').pop(), e, empty); };
    try {
      answer_(id, route.run(doc, params), routeFailed);
    } catch (e) {
      routeFailed(e);
    }
  }

  // Sends a handler's answer, which may be a promise of one.
  function answer_(id, result, onError) {
    if ( ! result || typeof result.then !== 'function' ) return respond(id, result);
    result.then(function(r) { respond(id, r); }).catch(onError);
  }

  function handleMessage(msg) {
    var method = msg.method;
    var params = msg.params;
    var id     = msg.id;

    // A RESPONSE to one of our own outbound requests: it carries an id but no
    // method (a client REQUEST carries both, so the method check keeps this
    // from ever swallowing one). Settle the waiting promise and stop — there
    // is nothing to dispatch and nothing to respond to.
    if ( id !== undefined && method === undefined && pendingOutbound[id] ) {
      var pending = pendingOutbound[id];
      delete pendingOutbound[id];
      if ( msg.error ) pending.reject(new Error(msg.error.message));
      else             pending.resolve(msg.result);
      return;
    }

    var timerStart = process.hrtime.bigint();
    try {
    // Table first, switch second: everything DOC_REQUESTS covers is answered
    // identically, so those methods never reach the switch below. What is left
    // in the switch is the set of methods that genuinely differ.
    var docRequest = DOC_REQUESTS[method];
    if ( docRequest ) { answerDocRequest_(method, docRequest, params, id); return; }

    switch ( method ) {
      case 'initialize':
        watchClientProcess(params && params.processId);
        errorsAsErrors = !! ( params && params.initializationOptions && params.initializationOptions.errorsAsErrors );
        // Feature toggles: defaults < foam-lsp.json at the workspace root <
        // this client's initializationOptions.foam. Handlers were created at
        // start()-scope with the all-defaults config; hand them the merged one
        // now that the client's layer has actually arrived.
        // One workspace root for the whole case: it locates foam-lsp.json here
        // and journals/locales.jrl further down.
        //
        // A client that sends no rootUri leaves this NULL rather than falling
        // back to process.cwd(). The cwd of an editor-spawned server is an
        // implementation detail of whoever spawned it — using it would give
        // ScaffoldHandler an arbitrary, invisible containment boundary, and
        // would read a foam-lsp.json belonging to some unrelated folder. Null
        // simply means those root-relative layers contribute nothing, and
        // scaffolding refuses outright (see scaffoldHandler.wsRoot below).
        // uriToPath_ decodeURIComponents the uri, and a client that sends a
        // non-percent-encoded rootUri containing a stray '%' makes that
        // throw. Degrade to no root (root-relative layers contribute
        // nothing) instead of failing initialize.
        var wsRoot = null;
        if ( params && params.rootUri ) {
          try {
            wsRoot = uriToPath_(params.rootUri);
          } catch (e) {
            console.error('[LSP] initialize: unusable rootUri "' + params.rootUri + '": ' + e.message);
          }
        }
        // EXPERIMENT: FTypechecks. Off unless a foam-check.config.json is found.
        ftc = FTypechecks.create({
          root: wsRoot, log: function(m) { console.error(m); },
          cache: fileModelCache, typingChecker: diagnosticsHandler.typingChecker, jrlHandler: jrlHandler, index: index
        });
        featureConfig = FeatureConfig.load({
          rootPath:        wsRoot,
          // A project that type-checks its models wants the typing rules.
          projectDefaults: ftc ? { 'diagnostics.typing': true } : null,
          initOptions:     params && params.initializationOptions && params.initializationOptions.foam
        });
        featureConfig.warnings.forEach(function(w) { console.error('[LSP] config: ' + w); });
        if ( ftc ) {
          ftcTurn = { watch: function() {
            setTimeout(function() { ftc.write(null); }, 0);   // after initialize is answered
            return ftc.watch(reindexFromDisk_);
          } };
          ftcLine.push(ftcTurn);
          ftcNextTurn_();
        }
        diagnosticsHandler.featureConfig = featureConfig;
        // The run over the project starts after this request is answered. FOAM_LSP_NO_CACHE
        // leaves nowhere for it to put its result.
        if ( ! process.env.FOAM_LSP_NO_INFER && ! process.env.FOAM_LSP_NO_CACHE && ! definitionHandler.binder.infer ) {
          try {
            definitionHandler.binder.infer = joinInfer_();
          } catch ( e ) {
            require('./logError').logLspError('infer: not started', e);
          }
        }
        // Diagnostic tags (faded unused code, struck-through deprecated
        // references) and relatedInformation (a second location) are
        // optional in the protocol. A client that did not declare them in
        // textDocument.publishDiagnostics may show them as noise or reject
        // the notification, so every handler that produces diagnostics —
        // the per-document one, the workspace scan's own and the journal
        // one — learns what the client declared and sends only that.
        var clientTD    = params && params.capabilities && params.capabilities.textDocument;
        var pubDiagCaps = ( clientTD && clientTD.publishDiagnostics ) || null;
        diagnosticsHandler.clientDiagnosticCaps = pubDiagCaps;
        jrlHandler.clientDiagnosticCaps = pubDiagCaps;
        jrlHandler.featureConfig        = featureConfig;
        // The pull lane (textDocument/diagnostic) has its own capability
        // block, and LSP 3.18 lets a client declare relatedInformation /
        // tagSupport there. A client may pull with a different consumer than
        // it pushes to, e.g. push says tagSupport [1, 2] and pull says [2].
        // Each field declared on the pull block wins; an undeclared one
        // falls back to what publishDiagnostics said.
        var pullDecl = ( clientTD && clientTD.diagnostic ) || {};
        pullDiagCaps = {
          relatedInformation: pullDecl.relatedInformation !== undefined ?
            pullDecl.relatedInformation : ( pubDiagCaps && pubDiagCaps.relatedInformation ),
          tagSupport: pullDecl.tagSupport || ( pubDiagCaps && pubDiagCaps.tagSupport )
        };
        codeActionHandler.featureConfig  = featureConfig;
        codeLensHandler.featureConfig    = featureConfig;
        memberHandler.featureConfig      = featureConfig;
        semanticTokenHandler.featureConfig = featureConfig;
        // What the client can render on a completion item (labelDetails,
        // the Deprecated tag). The completion handlers shape their items for
        // it, so an older client keeps getting exactly the fields it got
        // before.
        var completionItemSupport = params && params.capabilities &&
          params.capabilities.textDocument && params.capabilities.textDocument.completion &&
          params.capabilities.textDocument.completion.completionItem || null;
        completionHandler.completionItemSupport = completionItemSupport;
        memberHandler.completionItemSupport     = completionItemSupport;
        jrlHandler.completionItemSupport        = completionItemSupport;
        // Not a feature toggle: the scaffold command WRITES, and its dir
        // argument comes from whoever invoked it (an editor prompt, an agent
        // over MCP). wsRoot is the boundary it refuses to scaffold outside of.
        // requireWsRoot flips the handler from its bare-test default ("no
        // wsRoot, no containment check") to the server's rule: inside a client
        // session a missing root means REFUSE, never "scaffold anywhere".
        scaffoldHandler.requireWsRoot    = true;
        scaffoldHandler.wsRoot           = wsRoot || '';

        // i18n settings ride the same merge (featureConfig.i18n), but the
        // env-var and locales.jrl fallbacks below stay here: FeatureConfig
        // merges the three declared layers only — it never reads the
        // environment or the journals.
        var i18nOpts = featureConfig.i18n;
        if ( i18nOpts.sourceLanguage ) i18nHandler.sourceLanguage = i18nOpts.sourceLanguage;
        // An explicit-but-empty languages: [] is treated the same as unset —
        // falls through to journal derivation below — rather than as "no
        // languages wanted", so an empty config array never suppresses the
        // locales.jrl fallback.
        if ( Array.isArray(i18nOpts.languages) && i18nOpts.languages.length ) {
          i18nHandler.targetLanguages = i18nOpts.languages;
        } else if ( wsRoot ) {
          try {
            var localesPath = require('path').join(wsRoot, 'journals', 'locales.jrl');
            if ( require('fs').existsSync(localesPath) ) {
              i18nHandler.targetLanguages = i18nHandler.deriveLanguagesFromJournals(
                foam.parse.lsp.JrlLoader.create(), [ localesPath ]);
            }
          } catch (e) { console.error('[LSP] i18n language derivation failed:', e.message); }
        }

        // Translation provider config: explicit config wins, then env vars,
        // then HttpChatProvider's own built-in defaults (untouched when
        // neither is set).
        if ( i18nOpts.endpoint ) {
          provider.endpoints = [ i18nOpts.endpoint ];
        } else if ( process.env.OLLAMA_HOST ) {
          provider.endpoints = [ process.env.OLLAMA_HOST ];
        }
        if ( i18nOpts.model ) {
          provider.model = i18nOpts.model;
        } else if ( process.env.OLLAMA_TRANSLATION_MODEL ) {
          provider.model = process.env.OLLAMA_TRANSLATION_MODEL;
        }
        // Boot probe — fire-and-forget. Never await: an unreachable/slow
        // translation endpoint must not delay the initialize response.
        // Skipped when no target languages are configured (no initOpts
        // languages and no journals/locales.jrl): the translate feature can
        // never fire there, and the probe would just cost two loopback
        // fetches plus a "no translation model reachable" console line on
        // every boot. foam/i18nStatus still probes on demand.
        if ( ( i18nHandler.targetLanguages || [] ).length ) {
          i18nHandler.refreshAvailability().catch(function() {});
        }

        // Capabilities the client can turn off are ADDED below rather than
        // set to false: a client that never sees the capability never sends
        // the request, so the feature costs nothing at all — where `false`
        // still leaves some clients probing, and leaves the dispatch case as
        // the only thing standing between a request and the handler.
        var caps = {
          textDocumentSync: {
            openClose: true,
            change: 1,
            save: { includeText: false }
          },
          definitionProvider: true,
          referencesProvider: true,
          documentSymbolProvider: true,
          workspaceSymbolProvider: true,
          codeActionProvider: true,
          executeCommandProvider: {
            commands: [
              'foam.i18n.extractAndTranslate',
              'foam.i18n.translateMessage',
              'foam.scaffold.newClass',
              'foam.lens.info'
            ]
          },
          documentHighlightProvider: true,
          renameProvider: { prepareProvider: true },
          typeHierarchyProvider: true,
          implementationProvider: true,
          typeDefinitionProvider: true,
          callHierarchyProvider: true
          // No diagnosticProvider (pull): diagnostics are PUSHED via
          // publishDiagnostics on open/change and from the workspace scan.
          // Advertising pull here too made clients render every diagnostic
          // twice (push copy + pull copy).
          //
          // executeCommandProvider stays unconditional: its commands are
          // invoked from code actions the server itself offered, and each
          // command guards its own preconditions.
        };
        if ( featureConfig.enabled('completion') ) {
          caps.completionProvider = {
            triggerCharacters: ["'", '"', '.', ':', '$'],
            resolveProvider: false
          };
        }
        if ( featureConfig.enabled('hover') ) caps.hoverProvider = true;
        if ( featureConfig.enabled('signatureHelp') ) {
          caps.signatureHelpProvider = { triggerCharacters: ['(', ','] };
        }
        if ( featureConfig.enabled('folding') ) caps.foldingRangeProvider = true;
        if ( featureConfig.enabled('inlayHints') ) caps.inlayHintProvider = true;
        if ( featureConfig.enabled('documentColor') ) caps.colorProvider = true;
        if ( featureConfig.enabled('documentLink') ) {
          caps.documentLinkProvider = { resolveProvider: false };
        }
        if ( featureConfig.enabled('semanticTokens') ) {
          caps.semanticTokensProvider = {
            legend: {
              tokenTypes:     semanticTokenHandler.TOKEN_TYPES,
              tokenModifiers: semanticTokenHandler.TOKEN_MODIFIERS
            },
            full: true
          };
        }
        // The i18n lens needs BOTH its own flag and hints.i18nMissingLanguage
        // (see CodeLensHandler.handle — the lens is a translate offer, and the
        // hints flag is how a user withdraws those). Mirroring that coupling
        // here matters: advertising codeLensProvider for a config where both
        // lenses are effectively dead buys a textDocument/codeLens round trip
        // per open file, every one of them answered with [].
        var i18nLensLive = featureConfig.enabled('codeLens.i18n') &&
                           featureConfig.enabled('hints.i18nMissingLanguage');
        if ( i18nLensLive || featureConfig.enabled('codeLens.hierarchy') ) {
          caps.codeLensProvider = { resolveProvider: false };
        }

        respond(id, {
          capabilities: caps,
          experimental: {
            workspaceAnalyzer: true
          },
          serverInfo: { name: 'foam-lsp', version: '0.2.0' }
        });

        // Boot progress — sent AFTER the response above, never before: a
        // client hasn't agreed to workDoneProgress until it sees that
        // response, so notifying earlier is a protocol violation.
        //
        // Two gates, and both are the protocol's, not ours:
        //   1. The client must have DECLARED window.workDoneProgress. One that
        //      never did has nowhere to route these frames, so it gets nothing
        //      at all — not even the create request.
        //   2. The token only becomes ours to use once the client ACCEPTS the
        //      create request, so every $/progress frame lives inside its
        //      .then(). A rejected create means no frames whatsoever (the
        //      .catch only logs) — emitting on a token the client refused is
        //      exactly the violation the create request exists to prevent.
        //
        // RULING — these frames are near-instant BY DESIGN and that is not a
        // bug to fix here. The model load and buildFileIndex() at the top of
        // start() both complete before `initialize` is even dispatched, so by
        // the time this runs there is no remaining boot work to report against.
        // The report frame therefore carries the indexed class count as a boot
        // SUMMARY, not as progress against work still to come. The real boot
        // UX in VS Code is the extension's own status bar item
        // ($(loading~spin) FOAM: Indexing… → $(check) FOAM: Ready), which
        // spans the whole spawn-to-ready window this sequence cannot.
        var clientWindowCaps = params && params.capabilities && params.capabilities.window;
        if ( clientWindowCaps && clientWindowCaps.workDoneProgress ) {
          var bootProgressToken = 'foam-boot';
          var bootClassCount    = index.getAllClassIds().length;
          request('window/workDoneProgress/create', { token: bootProgressToken })
            .then(function() {
              notify('$/progress', { token: bootProgressToken,
                value: { kind: 'begin', title: 'FOAM LSP', message: 'loading models…' } });
              notify('$/progress', { token: bootProgressToken,
                value: { kind: 'report', message: 'indexing ' + bootClassCount + ' classes' } });
              notify('$/progress', { token: bootProgressToken, value: { kind: 'end' } });
            })
            .catch(function(e) {
              console.error('[LSP] workDoneProgress/create rejected: ' + (e && e.message));
            });
        }
        break;

      case 'initialized':
        // Config warnings (unknown flag names, unreadable foam-lsp.json)
        // surface to the USER here — console.error alone leaves a mistyped
        // flag invisible to whoever typed it. Deferred to initialized
        // because the spec forbids server->client notifications earlier.
        if ( featureConfig && featureConfig.warnings.length ) {
          notify('window/showMessage', { type: 2 /* Warning */,
            message: 'FOAM LSP config: ' + featureConfig.warnings.join('; ') });
        }
        catchUpWithBoot_();
        break;

      case 'shutdown':
        leaveInfer_(definitionHandler.binder);
        respond(id, null);
        break;

      case 'exit':
        quit();
        break;

      case 'textDocument/didOpen':
        var tdoc = params.textDocument;
        console.error('[LSP] didOpen: ' + tdoc.uri + ' lang=' + tdoc.languageId);
        documents[tdoc.uri] = { text: tdoc.text, version: tdoc.version || 0 };
        var okind = fileClassifier.classify(tdoc.uri, tdoc.text);
        if ( definitionHandler.binder.infer && okind === 'class' ) definitionHandler.binder.infer.opened(uriToPath_(tdoc.uri), tdoc.text);
        if ( okind === 'class' || okind === 'pom' ) pushDiagnostics(tdoc.uri, tdoc.text);
        if ( okind === 'jrl' ) pushJrlDiagnostics(tdoc.uri, tdoc.text);
        break;

      case 'textDocument/didChange':
        var uri = params.textDocument.uri;
        if ( params.contentChanges.length > 0 ) {
          documents[uri] = { text: params.contentChanges[0].text, version: params.textDocument.version || 0 };
          var ckind = fileClassifier.classify(uri, documents[uri].text);
          if ( ckind === 'class' || ckind === 'pom' ) pushDiagnostics(uri, documents[uri].text);
          if ( ckind === 'jrl' ) pushJrlDiagnostics(uri, documents[uri].text);
        }
        break;

      case 'textDocument/didSave':
        reindexFile(params.textDocument.uri);
        // Every index a journal feeds, dropped in one place. reindexFile
        // reaches index.invalidate only for a file that classifies as a
        // class, so a journal save reaches none of these on its own:
        //   - journalEntryIndex — entry positions for go-to-definition
        //   - symbol index: it carries the services.jrl rows, and a renamed
        //     service would keep answering workspace symbol search under its
        //     old name until an unrelated .js save
        //   - jrl usage index — journal references in find-references
        if ( isJrlFile(params.textDocument.uri) ) {
          journalEntryIndex.invalidate();
          index.invalidateSymbolIndex_();
          if ( typeof index.invalidateJrlUsageIndex === 'function' ) {
            index.invalidateJrlUsageIndex(params.textDocument.uri);
          }
        }
        break;

      case 'textDocument/didClose':
        delete documents[params.textDocument.uri];
        notify('textDocument/publishDiagnostics', { uri: params.textDocument.uri, diagnostics: [] });
        break;

      case 'textDocument/completion':
        var doc = documents[params.textDocument.uri];
        // JRL file completion
        if ( doc && isJrlFile(params.textDocument.uri) ) {
          try {
            var result = jrlHandler.handleCompletion(doc.text, params.position, params.textDocument.uri);
            respond(id, result);
          } catch (e) {
            console.error('[LSP] JRL completion error:', e.message);
            respond(id, { isIncomplete: false, items: [] });
          }
          break;
        }
        if ( ! isClassDoc(params.textDocument.uri, doc) ) {
          respond(id, { isIncomplete: false, items: [] });
          break;
        }
        try {
          var lines = doc.text.split('\n');
          var line = lines[params.position.line] || '';
          var prefix = line.substring(0, params.position.character);
          var result;
          // Try member completion first (this., .create({), or inside create block)
          result = memberHandler.handle(doc.text, params.position, params.textDocument.uri);
          // Then the completion handler.
          if ( ! result || result.items.length === 0 ) {
            result = completionHandler.handle(doc.text, params.position, params.textDocument.uri);
          }
          console.error('[LSP] completion: ' + result.items.length + ' items at line ' + params.position.line + ':' + params.position.character);
          respond(id, result);
        } catch (e) {
          console.error('[LSP] completion error:', e.message, e.stack);
          respond(id, { isIncomplete: false, items: [] });
        }
        break;

      case 'textDocument/hover':
        var doc = documents[params.textDocument.uri];
        console.error('[LSP] hover requested: ' + params.textDocument.uri);
        if ( ! doc ) { console.error('[LSP] hover: no doc'); respond(id, null); break; }
        // JRL file hover
        if ( isJrlFile(params.textDocument.uri) ) {
          try {
            var result = jrlHandler.handleHover(doc.text, params.position, params.textDocument.uri);
            respond(id, result);
          } catch (e) {
            failed(id, 'JRL hover', e, null);
          }
          break;
        }
        if ( ! isClassDoc(params.textDocument.uri, doc) && ! isJavaDoc(params.textDocument.uri, doc) ) { respond(id, null); break; }
        try {
          var result = hoverHandler.handle(doc.text, params.position, params.textDocument.uri);
          console.error('[LSP] hover: success');
          respond(id, result);
        } catch (e) {
          failed(id, 'hover', e, null);
        }
        break;

      case 'textDocument/definition':
        var doc = documents[params.textDocument.uri];
        if ( ! doc ) { respond(id, null); break; }
        // JRL file go-to-definition
        if ( isJrlFile(params.textDocument.uri) ) {
          try {
            var result = jrlHandler.handleDefinition(doc.text, params.position, params.textDocument.uri);
            respond(id, result);
          } catch (e) {
            failed(id, 'JRL definition', e, null);
          }
          break;
        }
        // The DefinitionHandler has a dedicated pom->class branch, so pom
        // docs are allowed through alongside class docs and .java files;
        // everything else still bails.
        var defKind = fileClassifier.classify(params.textDocument.uri, doc.text);
        if ( defKind !== 'class' && defKind !== 'pom' && ! isJavaDoc(params.textDocument.uri, doc) ) {
          respond(id, null); break;
        }
        try {
          var result = definitionHandler.handle(doc.text, params.position, params.textDocument.uri);
          console.error('[LSP] definition: success');
          respond(id, result);
        } catch (e) {
          failed(id, 'definition', e, null);
        }
        break;

      case 'foam/affectedChecked':
        // Custom request: answers once the closed files that the saves so far reach are checked.
        if ( affectedGoing_ ) affectedAsked_.push(id); else respond(id, null);
        break;

      case 'foam/validatePoms':
        // Custom request: returns { orphans, missing, duplicates } for the
        // POM membership audit. Surfaced via foam/analyzeWorkspace too;
        // also callable on demand.
        try {
          respond(id, pomValidator.validate());
        } catch (e) {
          console.error('[LSP] foam/validatePoms error:', e.message);
          respondError(id, -32603, e.message);
        }
        break;

      case 'foam/lint':
        // Custom request: registration-completeness findings. Params:
        // { scope?: 'all'|'paths', paths?, checks?, strategyTargets? }.
        // Non-blocking: lint yields between its checks, so hover/completion
        // keep responding while it runs.
        index.refreshDeclarations();   // a .java file written since the last lint is no save
        lintHandler.lint(params).then(function(result) {
          respond(id, result);
        }, function(e) {
          console.error('[LSP] foam/lint error:', e.message);
          respondError(id, -32603, e.message);
        });
        break;

      case 'foam/journalValues':
        // Custom request: the effective value of one property per journal
        // row. Params: { path, property, class? }. See JournalValuesHandler.
        try {
          respond(id, journalValuesHandler.values(params || {}));
        } catch (e) {
          console.error('[LSP] foam/journalValues error:', e.message);
          respondError(id, -32602, e.message);
        }
        break;

      case 'foam/analyzeWorkspace':
        // Non-blocking: analyzeAsync yields between chunks so hover/completion/
        // diagnostics keep responding while the workspace scan runs.
        try {
          workspaceAnalyzer.analyzeAsync(function(progress) {
            notify('foam/analyzeProgress', progress);
          }, function(results) {
            // Push diagnostics to Problems panel via standard LSP protocol
            for ( var uri in results.fileResults ) {
              notify('textDocument/publishDiagnostics', {
                uri: uri,
                diagnostics: results.fileResults[uri]
              });
            }
            // Also return results for sidebar tree view
            respond(id, {
              filesScanned:    results.filesScanned,
              filesWithIssues: results.filesWithIssues,
              warnings:        results.warnings,
              errors:          results.errors,
              infos:           results.infos,
              patterns:        results.patterns,
              fileResults:     results.fileResults
            });
          });
        } catch (e) {
          console.error('[LSP] analyzeWorkspace error:', e.message);
          respondError(id, -32603, e.message);
        }
        break;

      case 'foam/byName':
        var byNameFailed = function(e) { failed(id, 'foam/byName', e, null); };
        // Custom request: name-addressed navigation by class id. params:
        // { name, op } where op ∈ definition|typeDefinition|hover|references|
        // implementation|typeHierarchy|callHierarchy|permissions. Returns the same shapes as the
        // cursor-driven LSP methods so MCP reuses its shapers. null if the
        // name can't be resolved.
        try {
          var bnInfo = index.resolveSymbol(params && params.name);
          answer_(id, bnInfo ? byNameResult(bnInfo, params && params.op) : null, byNameFailed);
        } catch (e) {
          byNameFailed(e);
        }
        break;

      // Custom i18n methods (thin: parse args, read document text like
      // workspace/executeCommand does above, call I18nHandler, respond).
      // All three are async-dispatched the same way — a promise chain with
      // exactly one respond()/respondError() at its end — because
      // refreshAvailability/translateInto_ are network round trips
      // (foam/i18nStatus, foam/i18nTranslate) or because staying consistent
      // with the other two beats a needlessly-sync foam/i18nApply. Each gets
      // the same last-resort .catch() as workspace/executeCommand above: if
      // respond()/respondError() itself throws (e.g. EPIPE, client already
      // gone), that throw happens INSIDE a .catch handler here — unlike a
      // synchronous case's throw, that would otherwise become an unhandled
      // rejection rather than propagating normally, which could take the
      // whole server down.
      case 'foam/i18nStatus':
        Promise.resolve().then(function() {
          return i18nHandler.refreshAvailability();
        }).then(function() {
          respond(id, {
            available:       i18nHandler.translationReady,
            model:           i18nHandler.activeModel,
            endpoint:        ( provider.lastResult_ && provider.lastResult_.endpoint ) || '',
            targetLanguages: i18nHandler.targetLanguages || []
          });
        }).catch(function(e) {
          console.error('[LSP] foam/i18nStatus error:', e.message);
          respondError(id, -32603, e.message);
        }).catch(function(e) {
          console.error('[LSP] foam/i18nStatus reporting failed:', e.message);
        });
        break;

      case 'foam/i18nTranslate': {
        var trArgs = params || {};
        Promise.resolve().then(function() {
          var tdoc = documents[trArgs.uri];
          var ttext = tdoc ? tdoc.text : require('fs').readFileSync(uriToPath_(trArgs.uri), 'utf8');
          return trArgs.dryRun ?
            i18nHandler.dryRunTranslateStrings(trArgs.uri, ttext, trArgs.messageName, trArgs.languages) :
            i18nHandler.translateMessages(trArgs.uri, ttext, trArgs.messageName, trArgs.languages);
        }).then(function(r) {
          respond(id, r);
        }).catch(function(e) {
          console.error('[LSP] foam/i18nTranslate error:', e.message);
          respondError(id, -32603, e.message);
        }).catch(function(e) {
          console.error('[LSP] foam/i18nTranslate reporting failed:', e.message);
        });
        break;
      }

      case 'foam/i18nApply': {
        var apArgs = params || {};
        Promise.resolve().then(function() {
          var adoc = documents[apArgs.uri];
          var atext = adoc ? adoc.text : require('fs').readFileSync(uriToPath_(apArgs.uri), 'utf8');
          return i18nHandler.applyTranslations(atext, apArgs.uri, apArgs.translations || {});
        }).then(function(edit) {
          respond(id, { edit: edit, warnings: [] });
        }).catch(function(e) {
          console.error('[LSP] foam/i18nApply error:', e.message);
          respondError(id, -32603, e.message);
        }).catch(function(e) {
          console.error('[LSP] foam/i18nApply reporting failed:', e.message);
        });
        break;
      }

      case 'workspace/symbol':
        try {
          respond(id, workspaceSymbolHandler.handle(params.query));
        } catch (e) {
          failed(id, 'workspace/symbol', e, []);
        }
        break;

      // The promise-aware case. Two commands ride it:
      //   foam.i18n.*          — translating is a network round trip, so the
      //                          edit can't be built inside this synchronous
      //                          dispatch.
      //   foam.scaffold.newClass — builds its edit synchronously, but takes
      //                          the same applyEdit-then-answer path so the
      //                          new file and its pom entry land through the
      //                          client (one undo step, no server-side write).
      // Errors — provider down, anchor gone, client refused the edit — are
      // surfaced to the user as a message, never as a silent no-op.
      case 'workspace/executeCommand': {
        var cmdArgs = ( params.arguments && params.arguments[0] ) || {};

        // The informational hierarchy lens anchors on this — a click is a
        // deliberate no-op.
        if ( params.command === 'foam.lens.info' ) {
          respond(id, null);
          break;
        }

        // Anything not in executeCommandProvider.commands is answered as an
        // error HERE — without this, an unknown (or empty) command name
        // falls through into the i18n branch below and dies on
        // readFileSync(uriToPath_(undefined)).
        if ( params.command !== 'foam.scaffold.newClass' &&
             params.command !== 'foam.i18n.extractAndTranslate' &&
             params.command !== 'foam.i18n.translateMessage' ) {
          respondError(id, -32602, 'Unknown command: ' + params.command);
          break;
        }

        if ( params.command === 'foam.scaffold.newClass' ) {
          // Unlike the i18n commands this one carries no uri and reads no
          // open document: everything it needs is { dir, name } plus what it
          // reads off disk itself. On success it answers with the summary
          // rather than null, because the caller acts on it (opens `created`,
          // shows `warning`); on failure it answers null like the i18n path
          // and the reason travels as a showMessage error.
          Promise.resolve().then(function() {
            var scaffold = scaffoldHandler.newClass(cmdArgs);
            return request('workspace/applyEdit',
              { label: 'FOAM: New Class', edit: scaffold.edit })
              .then(function(applyResult) {
                throwIfDeclined_(applyResult);
                if ( scaffold.result.warning ) {
                  notify('window/showMessage', { type: 2 /* Warning */,
                    message: 'FOAM: New Class — ' + scaffold.result.warning });
                }
                respond(id, scaffold.result);
              });
          }).catch(function(e) {
            notify('window/showMessage', { type: 1 /* Error */, message: 'FOAM: New Class: ' + e.message });
            respond(id, null);
          }).catch(function(e) {
            console.error('[LSP] executeCommand reporting failed:', e.message);
          });
          break;
        }

        // Reading the text starts inside the promise chain so a bad/deleted
        // uri (readFileSync throwing) lands in the same catch as any other
        // failure instead of leaving the request unanswered.
        Promise.resolve().then(function() {
          var cdoc = documents[cmdArgs.uri];
          cmdArgs.text = cdoc ? cdoc.text : require('fs').readFileSync(uriToPath_(cmdArgs.uri), 'utf8');
          return i18nHandler.executeCommand(params.command, cmdArgs);
        }).then(function(r) {
          return request('workspace/applyEdit', { label: 'FOAM i18n translate', edit: r.edit })
            .then(function(applyResult) {
              throwIfDeclined_(applyResult);
              if ( r.warnings && r.warnings.length ) {
                notify('window/showMessage', { type: 2 /* Warning */,
                  message: 'Translation applied with warnings: ' + r.warnings.join('; ') });
              }
              respond(id, null);
            });
        }).catch(function(e) {
          notify('window/showMessage', { type: 1 /* Error */, message: 'FOAM i18n: ' + e.message });
          respond(id, null);   // executeCommand's result is unspecified; errors surface via showMessage
        }).catch(function(e) {
          // Last resort: the reporting itself failed — a client that died
          // mid-command makes the stdout write throw (EPIPE), and an
          // unhandled rejection would take the whole server down with it.
          console.error('[LSP] executeCommand reporting failed:', e.message);
        });
        break;
      }

      case 'textDocument/semanticTokens/full':
        var doc = documents[params.textDocument.uri];
        if ( ! doc ) { respond(id, { data: [] }); break; }
        // JRL file semantic tokens
        if ( isJrlFile(params.textDocument.uri) ) {
          try {
            var result = jrlHandler.handleSemanticTokens(doc.text);
            respond(id, result);
          } catch (e) {
            console.error('[LSP] JRL semanticTokens error:', e.message);
            respond(id, { data: [] });
          }
          break;
        }
        if ( ! isClassDoc(params.textDocument.uri, doc) ) { respond(id, { data: [] }); break; }
        try {
          var result = semanticTokenHandler.handle(doc.text, params.textDocument.uri);
          console.error('[LSP] semanticTokens: ' + (result.data.length / 5) + ' tokens');
          respond(id, result);
        } catch (e) {
          console.error('[LSP] semanticTokens error:', e.message, e.stack);
          respond(id, { data: [] });
        }
        break;

      case 'typeHierarchy/supertypes':
        try {
          respond(id, typeHierarchyHandler.supertypes(params.item));
        } catch (e) {
          failed(id, 'typeHierarchy/supertypes', e, []);
        }
        break;

      case 'typeHierarchy/subtypes':
        try {
          respond(id, typeHierarchyHandler.subtypes(params.item));
        } catch (e) {
          failed(id, 'typeHierarchy/subtypes', e, []);
        }
        break;

      case 'textDocument/diagnostic':
        // LSP 3.17 pull-diagnostic model. Caller asks for the diagnostics
        // of an arbitrary file without first didOpen-ing it. We read the
        // file fresh from disk so non-editor clients can query without a
        // document-open round trip.
        try {
          var dUri  = params.textDocument && params.textDocument.uri;
          if ( ! dUri ) { respondError(id, -32602, 'textDocument.uri is required'); break; }
          var dDoc  = documents[dUri];
          var dText = dDoc ? dDoc.text : null;
          if ( ! dText ) {
            var p = uriToPath_(dUri);
            if ( p ) {
              try { dText = require('fs').readFileSync(p, 'utf8'); } catch (re) {}
            }
          }
          // An empty list means checked and clean, so a failure answers an error.
          if ( dText === null ) { respondError(id, -32603, 'cannot read ' + dUri); break; }
          var items, unchecked;
          var dKind = fileClassifier.classify(dUri, dText);
          if ( dKind === 'jrl' ) {
            items = jrlHandler.handleDiagnostics(dText, dUri, pullDiagCaps);
          } else if ( dKind === 'class' || dKind === 'pom' ) {
            // 'pom' included: the pull path used to share the push lanes'
            // unreachable-pom bug (isFoamFile excludes POM by design).
            items = diagnosticsHandler.handle(dText, dUri, pullDiagCaps);
          } else {
            items = [];
            unchecked = true;   // no check reads this kind of file: not the same as clean
          }
          respond(id, { kind: 'full', items: items, foamUnchecked: unchecked });
        } catch (e) {
          // Every client gets the error: an empty list would say the file is clean.
          console.error('[LSP] textDocument/diagnostic error:', e.message);
          respondError(id, -32603, 'textDocument/diagnostic failed: ' + e.message);
        }
        break;

      case 'callHierarchy/incomingCalls':
        var incomingCallsFailed = function(e) { failed(id, 'callHierarchy/incomingCalls', e, []); };
        try {
          answer_(id, callHierarchyHandler.incomingCalls(params.item), incomingCallsFailed);
        } catch (e) {
          incomingCallsFailed(e);
        }
        break;

      case 'callHierarchy/outgoingCalls':
        var outgoingCallsFailed = function(e) { failed(id, 'callHierarchy/outgoingCalls', e, []); };
        try {
          answer_(id, callHierarchyHandler.outgoingCalls(params.item), outgoingCallsFailed);
        } catch (e) {
          outgoingCallsFailed(e);
        }
        break;

      default:
        if ( id !== undefined ) {
          respondError(id, -32601, 'Method not found: ' + method);
        }
    }
    } catch (e) {
      // A synchronous throw in any case above (a malformed uri hitting
      // decodeURIComponent, an unexpected shape in params) would otherwise
      // propagate through the stdin data handler and take the whole server
      // process down. Answer the request when there is one and keep serving.
      console.error('[LSP] ' + method + ' failed: ' + ( e && e.message ));
      if ( id !== undefined ) respondError(id, -32603, ( e && e.message ) || 'internal error');
    } finally {
      var elapsedMs = Number(process.hrtime.bigint() - timerStart) / 1e6;
      if ( method && elapsedMs >= LSP_TIMING_MIN_MS ) {
        console.error('[LSP] ⏱ ' + method + ' ' + elapsedMs.toFixed(1) + 'ms');
      }
    }
  }

  console.error('FOAM LSP server started. ' + index.getAllClassIds().length + ' classes indexed.');

  // Stops what this server keeps running, so a client that left holds nothing.
  function stop() {
    leaveInfer_(definitionHandler.binder);
    clearInterval(clientWatchTimer);
    clearTimeout(affectedReanalyzeTimer_);
    clearImmediate(affectedReanalyzeTurn_);
    var i = ftcLine.indexOf(ftcTurn);
    if ( i === -1 ) return;
    ftcLine.splice(i, 1);
    if ( ftcTurn.unwatch ) ftcTurn.unwatch();
    ftcNextTurn_();
  }

  return { stop: stop };
}

module.exports = { start: start };
