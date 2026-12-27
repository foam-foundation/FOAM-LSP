/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Its rows come from References.

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'CallHierarchyHandler',

  documentation: `Call hierarchy for FOAM methods — handles textDocument/prepareCallHierarchy +
    callHierarchy/{incomingCalls,outgoingCalls}. Incoming calls are the references that are
    calls; outgoing calls are the calls written in the method's body.`,

  requires: [
    'foam.parse.lsp.CursorAnalyzer',
    'foam.parse.lsp.References'
  ],

  constants: {
    SYMBOL_KIND_METHOD: 6
  },

  properties: [
    { name: 'index' },
    { name: 'cache' },
    {
      name: 'analyzer',
      factory: function() { return this.CursorAnalyzer.create(); }
    },
    {
      name: 'references',
      factory: function() { return this.References.create({ index: this.index }); }
    }
  ],

  methods: [
    function prepare(text, position, opt_uri) {
      var segment = this.analyzer.getSegmentAtPosition(text, position);
      if ( ! segment ) return null;

      var classId = this.cache.getClassIdAt(opt_uri || '', text, position.line);
      if ( ! classId ) return null;

      var cls = this.index.getClass(classId);
      if ( ! cls ) return null;

      // Confirm the cursor lands on one of the class's own methods.
      var methods = [];
      try { methods = cls.getOwnAxiomsByClass(foam.lang.Method); } catch (e) {}
      var hit = null;
      for ( var i = 0 ; i < methods.length ; i++ ) {
        if ( methods[i].name === segment ) { hit = methods[i]; break; }
      }
      if ( ! hit ) return null;

      return [ this.itemFor_(classId, segment) ];
    },

    async function incomingCalls(item) {
      if ( ! item || ! item.data || ! item.data.classId || ! item.data.memberName ) return [];
      var found = await this.references.find({ id: item.data.classId, member: item.data.memberName });
      var callers = new Map(), self = this, open = this.references.openTexts();
      found.rows.forEach(function(r) {
        if ( ! r.call || ! r.inside ) return;
        var key = r.inside.id + ' ' + r.inside.member;
        if ( ! callers.has(key) ) {
          // A hand-written .java caller is where the call was read, at the line of its method.
          // A class with no file of its own (an inner class) is where the call is, and so is a
          // caller that is no member of its class (the axiom that writes Java code).
          var at = r.inside.line !== undefined ? { uri: 'file://' + r.path, line: r.inside.line, character: r.inside.character } :
            ( ! self.index.getDeclaringFile(r.inside.id) || self.noMember_(r.inside.id, r.inside.member, open) ) &&
            { uri: 'file://' + r.path, line: r.line, character: r.character };
          callers.set(key, { from: self.itemFor_(r.inside.id, r.inside.member, at, open), fromRanges: [] });
        }
        callers.get(key).fromRanges.push(self.range_(r));
      });
      return Array.from(callers.values());
    },

    async function outgoingCalls(item) {
      /** The methods called in the body of the item's method, in the file that writes it. */
      if ( ! item || ! item.data || ! item.data.classId || ! item.data.memberName ) return [];
      var refs = this.references, world = refs.binder.world, open = refs.openTexts();
      world.opened = null;
      var m = refs.withOpen_(open, function() { return world.member(item.data.classId, item.data.memberName); });
      if ( m.state !== 'yes' ) return [];
      var path = m.file.path;
      var held = refs.withOpen_(open, function() { return world.openText_(path); });
      var text = held !== undefined ? held : ( await refs.readAll_([ path ], open) ).get(path);
      if ( text === undefined ) return [];

      var callees = new Map(), self = this;
      var rows = refs.withOpen_(open, function() { return refs.rowsOf_(text, path, null); });
      rows.forEach(function(row) {
        var s = row.symbol;
        if ( ! row.call || ! row.sure || ! s || ! s.member ) return;
        var inside = refs.insideOf_(text, path, row);
        if ( ! inside || inside.id !== m.owner || inside.member !== m.name ) return;
        var key = refs.withOpen_(open, function() { return refs.key_(s.id, s.member); });
        if ( ! key || key.property || key.owner === m.owner && key.name === m.name ) return;
        var id = key.owner + ' ' + key.name;
        if ( ! callees.has(id) ) callees.set(id, { to: self.itemFor_(key.owner, key.name, null, open), fromRanges: [] });
        callees.get(id).fromRanges.push(self.range_(refs.place_(text, path, row, true)));
      });
      return Array.from(callees.values());
    },

    function noMember_(classId, memberName, open) {
      var refs = this.references, world = refs.binder.world;
      world.opened = null;
      return refs.withOpen_(open, function() { return world.member(classId, memberName); }).state === 'no' &&
        ! this.index.symbolInfo_(classId, memberName);
    },

    function range_(r) {
      return { start: { line: r.line, character: r.character }, end: { line: r.line, character: r.character + r.length } };
    },

    function memberPlace_(classId, memberName, open) {
      var refs = this.references, world = refs.binder.world;
      world.opened = null;
      var m    = refs.withOpen_(open, function() { return world.member(classId, memberName); });
      var held = m.state === 'yes' && refs.withOpen_(open, function() { return world.openText_(m.file.path); }) !== undefined;
      var info = ! held && this.index.symbolInfo_(classId, memberName);
      // The index answers with the class's own line where it does not find the member's.
      if ( info && info.uri && info.line !== this.index.getClassLine(classId) ) return info;
      // An inner class, or one neither loaded nor declared here: its file still says where the member is.
      if ( m.state === 'yes' ) return { uri: 'file://' + m.file.path, line: m.line, character: m.column };
      if ( info && info.uri ) return info;
      return this.index.getSymbolPosition(classId, memberName, this.SYMBOL_KIND_METHOD);
    },

    function itemFor_(classId, memberName, opt_at, opt_open) {
      // The position carries its own uri, and it is not always the class's
      // file — a method can live in a refinement or on the Java side. Pair the
      // line with the file it came from.
      var filePath = this.index.getDeclaringFile(classId);
      // A call can be in a property's factory, which symbolInfo_ finds and a method's place does not.
      var pos      = opt_at || this.memberPlace_(classId, memberName, opt_open || this.references.openTexts());
      var uri      = pos.uri || ( filePath ? 'file://' + filePath
                                           : 'file:///' + classId.replace(/\./g, '/') );
      var range    = { start: { line: pos.line, character: pos.character }, end: { line: pos.line, character: pos.character } };
      return {
        name:           memberName,
        kind:           this.SYMBOL_KIND_METHOD,
        uri:            uri,
        range:          range,
        selectionRange: range,
        detail:         classId,
        data:           { classId: classId, memberName: memberName }
      };
    }
  ]
});
