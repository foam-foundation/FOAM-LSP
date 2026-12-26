/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp',
  name: 'World',

  documentation: `What a class has and where each member is written. The order of the
    classes comes from the live registry, or from the files for a class FOAM did not
    load; the places always come from the files (lib/read).`,

  constants: {
    // The lists of a model whose entries are members of the class.
    MEMBER_LISTS: [ 'properties', 'methods', 'actions', 'listeners', 'constants', 'messages', 'values', 'imports', 'requires', 'topics', 'classes' ]
  },

  properties: [
    {
      name: 'index',
      documentation: 'The FoamIndex: whether a class is loaded, and which files declare it.'
    },
    {
      name: 'opened',
      documentation: "The file being asked about, read from the editor's text rather than the disk.",
      value: null
    },
    {
      name: 'files_',
      factory: function() { return new Map(); }
    }
  ],

  methods: [
    function file(path) {
      /** { text, models: [ { id, refines, type, node, at, members } ] } of a file, or null. */
      if ( this.opened && this.opened.path === path ) return this.opened;
      var fs_ = require('fs'), stat;
      try { stat = fs_.statSync(path); } catch ( e ) { return null; }
      var hit = this.files_.get(path);
      if ( ! hit || hit.mtime !== stat.mtimeMs ) {
        hit = this.readText(fs_.readFileSync(path, 'utf8'));
        hit.mtime = stat.mtimeMs;
        hit.path  = path;
        this.files_.set(path, hit);
      }
      return hit;
    },

    function readText(text) {
      var tree = require('../lib/read/tree'), decl = require('../lib/read/declarations');
      var root = tree.parse(text).tree;
      var self = this, models = [];
      decl.calls(root).forEach(function(c) { self.readModel_(c.type, c.model, c.at, '', models); });
      return { text: text, root: root, models: models };
    },

    function readModel_(type, node, at, outer, out) {
      var decl    = require('../lib/read/declarations');
      var keys    = decl.keys(node);
      var str     = function(key) { var p = keys.get(key); return p && decl.str(p.value) || ''; };
      var refines = str('refines');
      if ( refines ) refines = this.index.fullIdOf(refines);
      var name = str('name'), pkg = str('package');
      var id   = outer ? outer + '.' + name : ( pkg && type !== 'LIB' ? pkg + '.' + name : name );
      var m    = { id: refines ? '' : id, refines: refines, type: type, node: node, at: at, members: new Map(), up: [] };
      out.push(m);

      if ( str('extends') ) m.extends = str('extends');
      [ 'mixins', 'implements' ].forEach(function(k) {
        var p = keys.get(k);
        if ( p ) decl.items(p.value).forEach(function(el) {
          var path = el.type === 'ObjectExpression' && decl.keys(el).get('path');
          var s    = decl.str(path ? path.value : el);
          if ( s ) m.up.push(s);
        });
      });

      var add = function(name, kind, at, extra) {
        if ( ! m.members.has(name) ) m.members.set(name, Object.assign({ name: name, kind: kind, at: at }, extra));
      };
      this.MEMBER_LISTS.forEach(function(list) {
        var p = keys.get(list);
        if ( ! p ) return;
        if ( list === 'imports' || list === 'requires' ) {
          decl.items(p.value).forEach(function(el) {
            var s = decl.str(el);
            if ( ! s ) return;
            var parts = s.trim().replace('?', '').split(/\s+as\s+/);
            var alias = parts[1] || ( list === 'requires' ? parts[0].split('.').pop() : parts[0] );
            add(alias, list, el.start, { target: parts[0] });
          });
          return;
        }
        decl.elements(p.value, list !== 'methods', list === 'constants').forEach(function(e) {
          add(list === 'messages' ? decl.constantize(e.name) : e.name, list, e.at);
        });
      });

      var props = keys.get('properties');
      if ( props ) decl.items(props.value).forEach(function(el) {
        var k = el.type === 'ObjectExpression' && decl.keys(el);
        if ( ! k || ! k.get('of') || ! k.get('name') ) return;
        var member = m.members.get(decl.str(k.get('name').value));
        if ( member ) member.of = decl.str(k.get('of').value);
      });

      var inner = keys.get('classes');
      if ( inner && ! refines ) {
        var self = this;
        decl.items(inner.value).forEach(function(el) {
          if ( el.type === 'ObjectExpression' ) self.readModel_('CLASS', el, el.start, id, out);
        });
      }
    },

    function modelsOf(id) {
      /** [ { file, model } ] that declare or refine the class, the refinements first. */
      var self = this, out = [], seen = {};
      var add = function(path, refines) {
        var f = path && self.file(path);
        if ( f ) f.models.forEach(function(m) {
          if ( ( refines ? m.refines : m.id ) === id ) out.push({ file: f, model: m });
        });
      };
      this.index.getRefinements(id).reverse().forEach(function(r) {
        if ( ! seen[r.path] ) { seen[r.path] = true; add(r.path, true); }
      });
      var own = this.index.getDeclaringFile(id);
      // An inner class has no file of its own.
      if ( ! own && id.indexOf('.') !== -1 ) own = this.index.getDeclaringFile(id.slice(0, id.lastIndexOf('.')));
      add(own, false);
      // A class that no pom lists yet is in the open file only.
      if ( this.opened && this.opened.path !== own ) add(this.opened.path, false);
      return out;
    },

    function classId(name) {
      /** The full id of a class FOAM loaded or a file declares, else null. */
      if ( ! name ) return null;
      if ( this.index.classExists(name) ) return this.index.fullIdOf(name);
      return this.index.getFilePath(name) ? name : null;
    },

    function parents(id) {
      /** The classes `id` takes members from, the nearest first; null when nothing is known of it. */
      var out = [], self = this;
      var cls = this.index.classExists(id) && this.index.getClass(id);
      var add = function(n) { var p = self.classId(n && ( n.path || n )) || self.classId('foam.lang.' + n); if ( p && p !== id ) out.push(p); };
      if ( cls ) {
        var model = cls.model_;
        ( model.mixins || [] ).forEach(add);
        cls.getOwnAxiomsByClass(foam.lang.Implements).forEach(function(i) { add(i.path); });
        ( model.implements || [] ).forEach(add);
        if ( id !== 'foam.lang.FObject' ) add(model.extends || 'foam.lang.FObject');
        return out;
      }
      var models = this.modelsOf(id);
      if ( ! models.length ) return null;
      models.forEach(function(d) {
        d.model.up.forEach(add);
        if ( ! d.model.refines && d.model.type === 'CLASS' ) add(d.model.extends || 'foam.lang.FObject');
      });
      return out;
    },

    function member(id, name) {
      /**
       * The member `name` of a class: { state: 'yes', owner, kind, target, file, at },
       * or state 'no', 'made' (the registry has it and no file writes it) or
       * 'not loaded' (a class it extends is neither loaded nor in a file).
       */
      var decl = require('../lib/read/declarations');
      var seen = {}, todo = [ id ], unread = false, constant = /^[A-Z][A-Z0-9_]*$/.test(name);
      for ( var i = 0 ; i < todo.length ; i++ ) {
        var c = todo[i];
        if ( seen[c] ) continue;
        seen[c] = true;
        var models = this.modelsOf(c), found = [];
        models.forEach(function(d) {
          var hit = d.model.members.get(name);
          // FOO_BAR is the constant of the property or action fooBar.
          if ( ! hit && constant ) d.model.members.forEach(function(e) {
            if ( ! hit && ( e.kind === 'properties' || e.kind === 'actions' || e.kind === 'constants' || e.kind === 'values' ) && decl.constantize(e.name) === name ) hit = e;
          });
          if ( hit ) found.push({ state: 'yes', owner: c, kind: hit.kind, target: hit.target, of: hit.of, file: d.file, at: hit.at });
        });
        if ( found.length ) return found.length > 1 && this.running_(found, c, name) || found[0];
        var up = this.parents(c);
        if ( up ) todo.push.apply(todo, up);
        else unread = true;
      }
      var cls = this.index.classExists(id) && this.index.getClass(id);
      return { state: cls && cls.getAxiomByName(name) ? 'made' : unread ? 'not loaded' : 'no' };
    },

    function running_(found, id, name) {
      /** Of several declarations of a method, the one whose text the live method has. */
      var cls  = this.index.classExists(id) && this.index.getClass(id);
      var code = cls && cls.getAxiomByName(name);
      code = code && typeof code.code === 'function' && String(code.code);
      return code && found.find(function(f) {
        var from = f.file.text.indexOf(code, f.at);
        return from !== -1 && from - f.at < 2000;
      });
    },

    function valueType(id, name) {
      /**
       * What the class writes about the value of a member: { inst: class id } or
       * { cls: class id }, or null when nothing is written.
       */
      var m = this.member(id, name);
      if ( m.state === 'yes' && m.kind === 'requires' ) { var r = this.classId(m.target); return r && { cls: r }; }
      if ( m.state === 'yes' && m.kind === 'classes' ) return { cls: m.owner + '.' + name };
      if ( m.state === 'yes' && m.kind === 'values' ) return { inst: m.owner };
      // A DAO the context holds is named for it.
      if ( m.state === 'yes' && m.kind === 'imports' ) return /DAO$/.test(name) ? { inst: 'foam.dao.DAO' } : null;
      var cls  = this.index.classExists(id) && this.index.getClass(id);
      var prop = cls && cls.getAxiomByName(name);
      var of;
      if ( prop && foam.lang.Property.isInstance(prop) ) {
        if ( foam.dao.DAOProperty && foam.dao.DAOProperty.isInstance(prop) ) return { inst: 'foam.dao.DAO' };
        if ( foam.lang.FObjectArray.isInstance(prop) || foam.lang.Reference.isInstance(prop) || foam.lang.Class.isInstance(prop) ) return null;
        of = prop.of && ( typeof prop.of === 'string' ? prop.of : prop.of.id );
      } else if ( m.state === 'yes' ) {
        // A class FOAM did not load: what its file writes.
        of = m.of;
      }
      of = this.classId(of);
      return of && of !== 'foam.lang.FObject' ? { inst: of } : null;
    }
  ]
});
