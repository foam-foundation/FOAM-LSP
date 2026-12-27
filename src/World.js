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
    MEMBER_LISTS: [ 'properties', 'methods', 'actions', 'listeners', 'constants', 'messages', 'values', 'imports', 'requires', 'topics', 'classes', 'templates', 'static' ]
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
      name: 'memo',
      documentation: "Set for the length of one request that asks the same members many times.",
      value: null
    },
    {
      name: 'openFiles',
      documentation: 'real path → text of the files an editor holds, set while find references reads.',
      value: null
    },
    {
      name: 'files_',
      factory: function() { return new Map(); }
    },
    {
      name: 'openModels_',
      factory: function() { return new Map(); }
    },
    {
      name: 'copying_',
      documentation: 'The __copyFrom__ paths being resolved: an entry may copy itself.',
      factory: function() { return new Set(); }
    }
  ],

  methods: [
    function request(f) {
      /** Runs `f` as one request: each file and member is looked up once. A nested call shares the memo. */
      if ( this.memo ) return f();
      this.memo = new Map();
      try { return f(); }
      finally { this.memo = null; }
    },

    function file(path) {
      /** { models } of a file on disk, or of the open one, or null. Only what member() and place() read is kept. */
      if ( this.opened && this.opened.path === path ) return this.opened;
      // A request that sets memo looks at each file once.
      var seen = this.memo && this.memo.get(path);
      if ( seen ) return seen;
      var text = this.openText_(path);
      if ( text !== undefined ) {
        var open = this.openModels_.get(path);
        if ( ! open || open.text !== text ) {
          open = { path: path, text: text, models: this.readText(text).models };
          open.models.forEach(function(m) { delete m.node; });
          this.openModels_.set(path, open);
        }
        if ( this.memo ) this.memo.set(path, open);
        return open;
      }
      var fs_ = require('fs'), stat;
      try { stat = fs_.statSync(path); } catch ( e ) { return null; }
      var hit = this.files_.get(path);
      if ( ! hit || hit.mtime !== stat.mtimeMs || hit.size !== stat.size ) {
        var models = this.readText(fs_.readFileSync(path, 'utf8')).models;
        models.forEach(function(m) { delete m.node; });
        hit = { path: path, mtime: stat.mtimeMs, size: stat.size, models: models };
        this.files_.set(path, hit);
      }
      if ( this.memo ) this.memo.set(path, hit);
      return hit;
    },

    function openText_(path) {
      /** The editor's text of a file, else undefined. */
      var open = this.openFiles;
      if ( ! open || ! open.size ) return undefined;
      if ( open.has(path) ) return open.get(path);
      try { return open.get(require('fs').realpathSync(path)); }
      catch ( e ) { if ( e.code !== 'ENOENT' && e.code !== 'ENOTDIR' ) throw e; }
    },

    function readText(text) {
      /** { text, root, models: [ { id, refines, type, node, line, members } ] } of a file's text. */
      var tree = require('../lib/read/tree'), decl = require('../lib/read/declarations');
      var root = tree.parse(text).tree;
      var self = this, models = [], starts = [ 0 ];
      for ( var i = text.indexOf('\n') ; i !== -1 ; i = text.indexOf('\n', i + 1) ) starts.push(i + 1);
      // Where a name written at or after offset `at` stands.
      var placeOf = function(at, name) {
        var lo = 0, hi = starts.length - 1;
        while ( lo < hi ) {
          var mid = ( lo + hi + 1 ) >> 1;
          if ( starts[mid] <= at ) lo = mid; else hi = mid - 1;
        }
        var end = lo + 1 < starts.length ? starts[lo + 1] : text.length;
        var named = name ? text.slice(at, end).indexOf(name) : -1;
        return { line: lo, column: at - starts[lo] + Math.max(0, named) };
      };
      decl.calls(root).forEach(function(c) { self.readModel_(c.type, c.model, c.at, '', models, placeOf); });
      return { text: text, root: root, models: models };
    },

    function readModel_(type, node, at, outer, out, placeOf) {
      var decl    = require('../lib/read/declarations');
      var keys    = decl.keys(node);
      var str     = function(key) { var p = keys.get(key); return p && decl.str(p.value) || ''; };
      var refines = str('refines');
      if ( refines ) refines = this.index.fullIdOf(refines);
      var name = str('name'), pkg = str('package');
      var id   = outer ? outer + '.' + name : ( pkg && type !== 'LIB' ? pkg + '.' + name : name );
      var m    = { id: refines ? '' : id, refines: refines, type: type, node: node, line: placeOf(at).line, members: new Map() };
      if ( outer ) m.outer = outer;
      out.push(m);

      // Its two names are members of the classes it joins, not of itself.
      if ( type === 'RELATIONSHIP' ) {
        var side = function(key) {
          var p = keys.get(key), n = p && decl.str(p.value);
          return n ? Object.assign({ name: n, kind: 'properties' }, placeOf(p.value.start, n)) : null;
        };
        m.relationship = {
          id: name ? id : decl.relationshipId(pkg, str('sourceModel'), str('targetModel'), str('forwardName')),
          forward: side('forwardName'),
          inverse: side('inverseName')
        };
      }

      if ( str('extends') ) m.extends = str('extends');
      var listed = function(k) {
        var p = keys.get(k);
        return p ? decl.items(p.value).map(function(el) {
          var path = el.type === 'ObjectExpression' && decl.keys(el).get('path');
          return decl.str(path ? path.value : el);
        }).filter(Boolean) : [];
      };
      m.mixins     = listed('mixins');
      m.earlyMixins = decl.earlyMixins(keys.get('mixins') && keys.get('mixins').value);
      m.implements = listed('implements');
      m.javaImports = listed('javaImports');
      m.javaSupers  = [ str('javaExtends') ].filter(Boolean).concat(listed('javaExtends'), listed('javaImplements'));
      var code = keys.get('javaCode');
      if ( code ) m.javaCode = code.value.start;

      var add = function(name, kind, at, extra) {
        if ( ! m.members.has(name) ) m.members.set(name, Object.assign({ name: name, kind: kind, at: at }, placeOf(at, name), extra));
      };
      var world = this;
      this.MEMBER_LISTS.forEach(function(list) {
        var p = keys.get(list);
        if ( ! p ) return;
        if ( list === 'imports' || list === 'requires' ) {
          decl.aliases(p.value, list === 'requires').forEach(function(e) { add(e.name, list, e.at, e.type ? { target: e.target, typeName: e.type } : { target: e.target }); });
          return;
        }
        decl.elements(p.value, list !== 'methods', list === 'constants').forEach(function(e) {
          add(list === 'messages' ? decl.constantize(e.name) : e.name, list, e.at, e.type && { typeName: e.type, args: world.readArgs(e.args) });
        });
      });
      // ids: makes the property id, but [ 'id' ] keeps the one the class has.
      if ( keys.get('ids') && listed('ids').join() !== 'id' ) add('id', 'properties', keys.get('ids').start);

      // { __copyFrom__: 'a.B.SOME_NAME' } has the name of what it copies, which is read when asked.
      var listedProps = keys.get('properties');
      m.copies = ( listedProps ? decl.items(listedProps.value) : [] ).map(function(el) {
        var k = el.type === 'ObjectExpression' && decl.keys(el);
        var from = k && ! k.get('name') && k.get('__copyFrom__');
        return from && decl.str(from.value) && Object.assign({ from: decl.str(from.value) }, placeOf(from.value.start));
      }).filter(Boolean);

      // What a member writes about its type, which Java needs for a class FOAM did not load.
      [ 'properties', 'methods', 'actions', 'listeners', 'constants' ].forEach(function(list) {
        var p = keys.get(list);
        if ( p ) decl.items(p.value).forEach(function(el) {
          var k = el.type === 'ObjectExpression' && decl.keys(el);
          if ( ! k || ! k.get('name') ) return;
          var member = m.members.get(decl.str(k.get('name').value));
          if ( ! member ) return;
          if ( k.get('args') ) member.args = world.readArgs(k.get('args').value);
          if ( k.get('javaCode') || k.get('abstract') ) member.java = true;
          [ 'of', 'class', 'type', 'javaType' ].forEach(function(key) {
            var v = k.get(key) && decl.str(k.get(key).value);
            if ( v ) member[key === 'class' ? 'propClass' : key === 'type' ? 'typeName' : key] = v;
          });
        });
      });

      var inner = keys.get('classes');
      if ( inner && ! refines ) {
        var self = this;
        decl.items(inner.value).forEach(function(el) {
          if ( el.type === 'ObjectExpression' ) self.readModel_('CLASS', el, el.start, id, out, placeOf);
        });
      }
    },

    function readArgs(node) {
      /** [ { name, type } ] of a written args: value, a list of objects or one 'Type name, ...' string. */
      var decl = require('../lib/read/declarations'), out = [];
      var written = typeof node === 'string' ? node : decl.str(node);
      if ( written !== undefined ) written.split(',').forEach(function(a) {
        var p = a.trim().split(/\s+/);
        if ( p.length > 1 ) out.push({ type: p.slice(0, -1).join(' '), name: p[p.length - 1] });
      });
      else if ( node && node.type === 'ArrayExpression' ) node.elements.forEach(function(el) {
        var k = el && el.type === 'ObjectExpression' && decl.keys(el);
        var name = k && k.get('name') && decl.str(k.get('name').value);
        var type = k && ( k.get('javaType') || k.get('type') );
        if ( name ) out.push({ name: name, type: type && decl.str(type.value) || '' });
      });
      return out;
    },

    function modelsOf(id) {
      /** [ { file, model } ] that declare the class, then that refine it, in the order FOAM installs them. */
      var self = this, out = [];
      var add = function(path, refines) {
        var f = path && self.file(path);
        if ( f ) f.models.forEach(function(m) {
          if ( ( refines ? m.refines : m.id ) === id ) out.push({ file: f, model: m });
        });
      };
      var open = this.opened && this.opened.path, dot = id.lastIndexOf('.');
      var own = this.index.getFilePath(id);
      // A loaded inner class, at any depth, is in its outer's file. This comes first: getDeclaringFile may read every file.
      for ( var at = id ; ! own && at.indexOf('.') !== -1 && this.index.classExists(at) ; ) {
        at  = at.slice(0, at.lastIndexOf('.'));
        own = this.index.getFilePath(at);
      }
      // Two files that no pom lists may declare one id: the open file's own class is meant there.
      var here = ! own && open && this.opened.models.some(function(m) { return m.id === id; });
      if ( ! own && ! here ) own = this.index.getDeclaringFile(id) || dot !== -1 && this.index.getDeclaringFile(id.slice(0, dot));
      add(own, false);
      // A class that no pom lists yet is in the open file only, and so may a refinement be.
      if ( open && open !== own ) add(open, false);
      var paths = new Set(this.index.getRefinements(id).map(function(r) { return r.path; }));
      if ( open ) paths.add(open);
      paths.forEach(function(path) { add(path, true); });
      return out.concat(this.relationshipRows_(id));
    },

    function relationshipRows_(id) {
      /**
       * A row for each relationship that gives the class a member, at the name the
       * foam.RELATIONSHIP call writes. FOAM installs them on the class after its own.
       */
      var self = this, cls = this.index.classExists(id) && this.index.getClass(id);
      if ( ! cls || ! cls.axiomMap_ ) return [];   // a relationship's own id is registered too
      // By field, not by class: a save of Relationship.js makes a new class, and these keep the old one.
      return this.index.ownAxioms_(id).filter(function(a) { return a.sourceModel && a.targetModel; }).flatMap(function(r) {
        var f, written;
        self.index.relationshipFiles(r.id).some(function(path) {
          f = self.file(path);
          return written = f && f.models.find(function(m) { return m.relationship && m.relationship.id === r.id; });
        });
        if ( ! written ) return [];
        var members = new Map(), rel = written.relationship;
        var add = function(end, model) {
          if ( end && self.index.fullIdOf(model) === id ) members.set(end.name, end);
        };
        add(rel.forward, r.sourceModel);
        if ( ! r.oneWay ) add(rel.inverse, r.targetModel);
        return [ { file: f, model: { refines: id, fromRelationship: true, members: members, copies: [], mixins: [], implements: [], javaImports: [], javaSupers: [] } } ];
      });
    },

    function classId(name) {
      /** The full id of a class FOAM loaded or a file declares, else null. */
      if ( ! name ) return null;
      if ( this.index.classExists(name) ) {
        // A class registered under a second name (foam.net.BaseHTTPRequest) is written under its own.
        var cls = this.index.getClass(name);
        return cls && cls.id || this.index.fullIdOf(name);
      }
      // A class of the open file that no pom lists.
      if ( this.opened && this.opened.models.some(function(m) { return m.id === name; }) ) return name;
      // A bare name is a short one here, not a demo file's class with no package.
      return this.index.getFilePath(name) || name.indexOf('.') !== -1 && this.index.unlistedClasses_()[name] ? name : null;
    },

    function sources(id) {
      /**
       * Where `id` takes its members from (lib/memberOrder.js), its rows as { file, model }.
       * `unread` is set when one of those classes is neither loaded nor in a file.
       */
      var self = this, unread = false, LISTS = { mix: 'mixins', early: 'earlyMixins', impl: 'implements' };
      var toId = function(n) {
        var p = n.path || n;
        return self.classId(p) || self.classId('foam.lang.' + p);
      };
      var out = require('../lib/memberOrder').sources(id, function(c) {
        var cls  = self.index.classExists(c) && self.index.getClass(c);
        var rows = self.modelsOf(c);
        if ( ! rows.length && ! cls ) { unread = true; return null; }
        var own = rows.find(function(d) { return ! d.model.refines; });
        // A class made by code has no model in a file: the registry's lists stand in.
        if ( cls && rows.every(function(d) { return d.model.fromRelationship; }) ) rows.unshift({ model: { members: new Map(), mixins: cls.model_.mixins, implements: cls.model_.implements,
          earlyMixins: ( cls.model_.mixins || [] ).filter(function(x) { return x.priority > 100; }) } });
        return {
          rows: rows,
          isInterface: !! own && own.model.type === 'INTERFACE',
          listed: function(from, key) {
            var names = from.flatMap(function(d) { return d.model[LISTS[key]] || []; });
            return names.map(function(n) {
              var to = toId(n);
              if ( ! to ) unread = true;
              return to;
            }).filter(Boolean);
          },
          superId: function() {
            var up = cls ? cls.model_.extends : own && own.model.extends;
            return c === 'foam.lang.FObject' ? null : up && toId(up) || 'foam.lang.FObject';
          }
        };
      });
      out.unread = unread;
      return out;
    },

    function declared_(models, name) {
      /** The declarations of `name` in these models of a class. */
      var decl = require('../lib/read/declarations');
      var constant = /^[A-Z][A-Z0-9_]*$/.test(name), found = [], self = this;
      models.forEach(function(d) {
        var hit = d.model.members.get(name);
        // FOO_BAR is the constant of the property or action fooBar.
        if ( ! hit && constant ) d.model.members.forEach(function(e) {
          if ( ! hit && ( e.kind === 'properties' || e.kind === 'actions' || e.kind === 'constants' || e.kind === 'values' ) && decl.constantize(e.name) === name ) hit = e;
        });
        if ( ! hit ) hit = self.copied_(d.model.copies || [], name);
        if ( hit ) found.push(Object.assign({ state: 'yes', file: d.file, isMethod: [ 'methods', 'templates', 'static' ].indexOf(hit.kind) !== -1 }, hit));
      });
      return found;
    },

    function copied_(copies, name) {
      /** The entry among these __copyFrom__ ones whose name, or its constant, is `name`, else null. */
      var decl = require('../lib/read/declarations'), constant = decl.constantize(name);
      for ( var i = 0 ; i < copies.length ; i++ ) {
        var c = copies[i], dot = c.from.lastIndexOf('.'), written = c.from.slice(dot + 1);
        // The path ends in the constant of the copied property, or in its name.
        if ( written !== name && written !== constant || this.copying_.has(c.from) ) continue;
        var owner = this.classId(c.from.slice(0, dot));
        if ( ! owner ) continue;
        this.copying_.add(c.from);
        try { var m = this.member(owner, written); }
        finally { this.copying_.delete(c.from); }
        if ( m.state === 'yes' && ( m.name === name || decl.constantize(m.name) === name ) )
          return { name: m.name, kind: 'properties', line: c.line, column: c.column, at: c.at };
      }
      return null;
    },

    function constantType(id, name) {
      /**
       * { inst: class id } when `name` is the constant of a property or an action of
       * the class, `OWNER` of `owner`: the property itself, not its value. Else null.
       */
      var m = this.member(id, name);
      if ( m.state !== 'yes' || m.name === name || m.kind !== 'properties' && m.kind !== 'actions' ) return null;
      var cls   = this.index.classExists(id) && this.index.getClass(id);
      var axiom = cls && cls.getAxiomByName(m.name);
      var type  = axiom && axiom.cls_ ? axiom.cls_.id :
        m.propClass && ( this.classId(m.propClass) || this.classId('foam.lang.' + m.propClass) );
      return { inst: type || ( m.kind === 'actions' ? 'foam.lang.Action' : 'foam.lang.Property' ) };
    },

    function member(id, name) {
      // What only the open file declares is found while it is the open one, so an answer
      // made then, or without it, is not another file's.
      if ( ! this.memo || this.opened && this.openedAlone_() ) return this.member_(id, name);
      var key = id + ' ' + name, hit = this.memo.get(key);
      if ( ! hit ) this.memo.set(key, hit = this.member_(id, name));
      return hit;
    },

    function openedAlone_() {
      /** Whether the open file declares or refines a class that modelsOf reads it for only while it is open. */
      var o = this.opened;
      if ( o.alone === undefined ) {
        var index = this.index;
        o.alone = o.models.some(function(m) {
          if ( m.refines ) return ! index.getRefinements(m.refines).some(function(r) { return r.path === o.path; });
          var own = index.getDeclaringFile(m.id) || index.getDeclaringFile(m.id.slice(0, m.id.lastIndexOf('.')));
          return own !== o.path;
        });
      }
      return o.alone;
    },

    function member_(id, name) {
      /**
       * The member `name` of a class: { state: 'yes', owner, kind, target, file, name, line, column },
       * or state 'no' (no file writes it) or 'not loaded' (a class it extends is
       * neither loaded nor in a file).
       */
      var self = this, from = this.sources(id);
      var hit = require('../lib/memberOrder').first(id, from, function(s) {
        var found = self.declared_(s.rows, name);
        if ( ! found.length ) return null;
        // A class may declare a method twice: the first may not be the one that runs.
        var all = self.declared_(self.modelsOf(s.id), name);
        var one = all.length > 1 && self.running_(all, s.id, name) || found[found.length - 1];
        one.owner = s.id;
        return one;
      });
      return hit || { state: from.unread ? 'not loaded' : 'no' };
    },

    function running_(found, id, name) {
      /** Of several declarations of a method, the one whose text the live method has. */
      var cls  = this.index.classExists(id) && this.index.getClass(id);
      var code = cls && cls.getAxiomByName(name);
      code = code && typeof code.code === 'function' && String(code.code);
      return code && found.find(function(f) {
        var text = f.file.text;
        if ( text === undefined ) {
          try { text = require('fs').readFileSync(f.file.path, 'utf8'); }
          catch ( e ) { require('./logError').logLspError('running_ ' + f.file.path, e); return false; }
        }
        var from = text.indexOf(code, f.at);
        return from !== -1 && from - f.at < 2000;
      });
    },

    function valueType(id, name) {
      /**
       * What the class writes about the value of a member: { inst: class id } or
       * { cls: class id }, or null when nothing is written.
       */
      var property = this.constantType(id, name);
      if ( property ) return property;
      var m = this.member(id, name);
      if ( m.state === 'yes' && m.kind === 'requires' ) { var r = this.classId(m.target); return r && { cls: r }; }
      if ( m.state === 'yes' && m.kind === 'classes' ) return { cls: m.owner + '.' + name };
      if ( m.state === 'yes' && m.kind === 'values' ) return { inst: m.owner };
      // A DAO the context holds is named for it.
      if ( m.state === 'yes' && m.kind === 'imports' ) return /DAO$/.test(name) ? { inst: 'foam.dao.DAO' } : null;
      var cls  = this.index.classExists(id) && this.index.getClass(id);
      var prop = cls && cls.getAxiomByName(name);
      var of;
      // The value of such a property is a list, an id or a class, not an instance of its `of`.
      var holdsOther = function(type) {
        return !! type && [ foam.lang.FObjectArray, foam.lang.Reference, foam.lang.Class ].some(function(c) { return c === type || c.isSubClass(type); });
      };
      if ( prop && foam.lang.Property.isInstance(prop) ) {
        if ( holdsOther(prop.cls_) ) return null;
        of = prop.of && ( typeof prop.of === 'string' ? prop.of : prop.of.id );
      } else if ( m.state === 'yes' ) {
        // A class FOAM did not load: what its file writes.
        var type = m.propClass && ( this.classId(m.propClass) || this.classId('foam.lang.' + m.propClass) );
        if ( type && holdsOther(this.index.getClass(type)) ) return null;
        of = m.of;
      }
      of = this.classId(of);
      return of && of !== 'foam.lang.FObject' ? { inst: of } : null;
    }
  ]
});
