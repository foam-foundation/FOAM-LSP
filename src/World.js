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
      var m    = { id: refines ? '' : id, refines: refines, type: type, node: node, at: at, members: new Map() };
      out.push(m);

      if ( str('extends') ) m.extends = str('extends');
      var listed = function(k) {
        var p = keys.get(k);
        return p ? decl.items(p.value).map(function(el) {
          var path = el.type === 'ObjectExpression' && decl.keys(el).get('path');
          return decl.str(path ? path.value : el);
        }).filter(Boolean) : [];
      };
      m.mixins     = listed('mixins');
      m.implements = listed('implements');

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
      // A class of the open file that no pom lists.
      if ( this.opened && this.opened.models.some(function(m) { return m.id === name; }) ) return name;
      return this.index.getFilePath(name) ? name : null;
    },

    function sources(id) {
      /**
       * Where `id` takes its members from, the one that wins first, as { id, models }.
       * FOAM installs a model's mixins after its own members (foam3 src/foam/lang/Mixin.js,
       * priority 19) and a refinement after the class; then come the interfaces, the last
       * listed first, then the superclass. `unread` is set when one of them is neither
       * loaded nor in a file.
       */
      var self = this, out = [], seen = new Set();
      var add = function(c, whole) {
        if ( seen.has(c) ) return;
        seen.add(c);
        var cls    = self.index.classExists(c) && self.index.getClass(c);
        var models = self.modelsOf(c);
        if ( ! models.length && ! cls ) { out.unread = true; return; }
        // A class made by code has no model in a file: the registry's lists stand in.
        var lists = models.length ? models.map(function(d) { return d.model; }) :
          [ { mixins: cls.model_.mixins || [], implements: cls.model_.implements || [] } ];
        var last = function(rows, key) {
          [].concat.apply([], rows.map(function(m) { return m[key] || []; })).reverse().forEach(function(n) {
            var p = n.path || n;
            var to = self.classId(p) || self.classId('foam.lang.' + p);
            if ( to ) add(to, false); else out.unread = true;
          });
        };
        var own = models.find(function(d) { return ! d.model.refines; });
        if ( own && own.model.type === 'INTERFACE' ) {
          out.push({ id: c, models: models, isInterface: true });
          last(lists, 'mixins');
        } else {
          models.forEach(function(d) {
            last([ d.model ], 'mixins');
            out.push({ id: c, models: [ d ] });
          });
          if ( ! models.length ) { last(lists, 'mixins'); out.push({ id: c, models: [] }); }
        }
        last(lists, 'implements');
        if ( ! whole || c === 'foam.lang.FObject' ) return;
        var up = cls ? cls.model_.extends : own && own.model.extends;
        add(self.classId(up) || self.classId('foam.lang.' + up) || 'foam.lang.FObject', true);
      };
      add(id, true);
      return out;
    },

    function declared_(models, name) {
      /** The declarations of `name` in these models of a class. */
      var decl = require('../lib/read/declarations');
      var constant = /^[A-Z][A-Z0-9_]*$/.test(name), found = [];
      models.forEach(function(d) {
        var hit = d.model.members.get(name);
        // FOO_BAR is the constant of the property or action fooBar.
        if ( ! hit && constant ) d.model.members.forEach(function(e) {
          if ( ! hit && ( e.kind === 'properties' || e.kind === 'actions' || e.kind === 'constants' || e.kind === 'values' ) && decl.constantize(e.name) === name ) hit = e;
        });
        if ( hit ) found.push({ state: 'yes', kind: hit.kind, target: hit.target, of: hit.of, file: d.file, at: hit.at });
      });
      return found;
    },

    function member(id, name) {
      /**
       * The member `name` of a class: { state: 'yes', owner, kind, target, file, at },
       * or state 'no' (no file writes it) or 'not loaded' (a class it extends is
       * neither loaded nor in a file).
       */
      var from = this.sources(id), declared = null;
      for ( var i = 0 ; i < from.length ; i++ ) {
        var c = from[i].id, found = this.declared_(from[i].models, name);
        if ( ! found.length ) continue;
        // A class may declare a method twice: the first may not be the one that runs.
        var all = this.declared_(this.modelsOf(c), name);
        var hit = all.length > 1 && this.running_(all, c, name) || found[0];
        hit.owner = c;
        // An interface's method has no code, so a superclass's own stays; FObject's does not
        // (foam3 src/foam/lang/Interface.js, InterfaceMethod).
        if ( c !== id && from[i].isInterface && hit.kind === 'methods' ) { declared = declared || hit; continue; }
        if ( declared && c === 'foam.lang.FObject' ) break;
        return hit;
      }
      if ( declared ) return declared;
      return { state: from.unread ? 'not loaded' : 'no' };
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
