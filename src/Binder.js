/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp',
  name: 'Binder',

  documentation: `What the name at a position of a JavaScript file means, from the syntax
    tree (lib/read) and the World. A row is { start, end, symbol: { id, member? }, role,
    sure, why }. Where no class is written for a receiver, the inference over the project
    (lib/infer) is asked; without it such a name gives an unsure row that says so.`,

  requires: [ 'foam.parse.lsp.World' ],

  constants: {
    // Hooks of a property that FOAM calls with the object as `this`.
    OBJECT_HOOKS: [ 'factory', 'expression', 'adapt', 'preSet', 'postSet', 'getter', 'setter' ],
    // Calls whose function argument FOAM runs with the same `this`.
    SAME_THIS_CALLS: [ 'slot', 'dynamic' ],
    // Lists of member names of the class that holds them.
    NAME_LISTS: [ 'tableColumns', 'searchColumns', 'ids', 'exports' ],
    // Keys of a model whose strings may name a class by its short name.
    CLASS_KEYS: [ 'class', 'extends', 'of', 'type', 'javaType', 'implements', 'mixins', 'refines', 'requires', 'javaExtends', 'javaImplements', 'javaThrows' ],
    // Those a Java type is written in, where String and its like are Java's own.
    JAVA_KEYS: [ 'type', 'javaType', 'javaExtends', 'javaImplements', 'javaThrows' ]
  },

  properties: [
    { name: 'index' },
    {
      name: 'infer',
      documentation: 'lib/infer/client, set by the server.',
      value: null
    },
    {
      name: 'world',
      factory: function() { return this.World.create({ index: this.index }); }
    },
    {
      name: 'scopes_',
      documentation: 'What scan_ found in each function node.',
      factory: function() { return new WeakMap(); }
    }
  ],

  methods: [
    function at(text, offset, path) {
      /** The row of the name at `offset` of the file at `path`, or null when there is no FOAM name there. */
      var nodes = this.nodesAt_(text, offset, path);
      var node = nodes[nodes.length - 1], parent = nodes[nodes.length - 2];
      if ( node.type === 'Literal' && typeof node.value === 'string' ) return this.string_(nodes);
      if ( node.type !== 'Identifier' || ! parent ) return null;
      if ( parent.type === 'MemberExpression' && parent.property === node && ! parent.computed ) return this.memberAccess_(nodes);
      if ( parent.type === 'Property' && parent.key === node ) return this.key_(nodes);
      return null;
    },

    function nodesAt_(text, offset, path) {
      // A request with no file has a name of its own, so the text's classes are still read.
      path = path || '(open file)';
      if ( ! this.last_ || this.last_.text !== text || this.last_.path !== path ) {
        this.last_ = this.world.readText(text);
        this.last_.path = path;
      }
      this.world.opened = this.last_;
      return require('../lib/read/tree').at(this.last_.root, offset);
    },

    function receiverAt(text, offset, path) {
      /**
       * What stands before the name at `offset`: { model, key, own, short, type }, `type` as
       * typeOf_ gives it. `key` is a name written as a key of create(), `own` a member of
       * this or self, `short` the X of a `this.X` receiver. Null where the name is neither.
       */
      var nodes = this.nodesAt_(text, offset, path);
      var node = nodes[nodes.length - 1], parent = nodes[nodes.length - 2];
      if ( node.type !== 'Identifier' || ! parent ) return null;
      var model = this.modelAt_(nodes), id = model && model.id;
      if ( parent.type === 'MemberExpression' && parent.property === node && ! parent.computed ) {
        var dotted = this.dotted_(parent.object, nodes), whole = dotted && this.world.classId(dotted);
        if ( whole ) return { model: id, type: { cls: whole } };
        return { model: id, own: this.isOwn_(parent.object), short: this.shortName_(parent.object),
          type: this.typeOf_(parent.object, nodes.slice(0, -2)) };
      }
      var object = nodes[nodes.length - 3], call = nodes[nodes.length - 4];
      // acorn gives a shorthand's value a node of its own.
      if ( parent.type !== 'Property' || parent.key !== node && ! parent.shorthand || ! call || call.type !== 'CallExpression' ) return null;
      var c = call.callee;
      if ( call.arguments[0] !== object || c.type !== 'MemberExpression' || c.property.name !== 'create' ) return null;
      var t = this.typeOf_(c.object, nodes.slice(0, -3));
      return { model: id, key: true, short: this.shortName_(c.object), type: t && t.cls ? t : null };
    },

    function isOwn_(expr) {
      return expr.type === 'ThisExpression' || expr.name === 'self';
    },

    function shortName_(expr) {
      return expr.type === 'MemberExpression' && ! expr.computed && this.isOwn_(expr.object) ? expr.property.name : null;
    },

    function occurrences(text, path) {
      /**
       * The rows of every name of the file read through a value: each member after a dot, and
       * each variable whose class is written ({ local: true, declaration }).
       */
      this.nodesAt_(text, 0, path);
      var tree = require('../lib/read/tree'), out = [], at = [];
      var stack = [ { node: this.last_.root, depth: 0 } ];
      // One request: a member is looked up once.
      this.world.memo = new Map();
      try {
        while ( stack.length ) {
          var item = stack.pop(), node = item.node;
          at.length = item.depth;
          at.push(node);
          var parent = at[at.length - 2];
          if ( node.type === 'MemberExpression' && ! node.computed ) {
            var row = this.memberAccess_(at.concat(node.property));
            var model = row && row.why === 'this unknown' && this.modelAt_(at);
            if ( model && model.id ) row = this.memberRow_(node.property, model.id, node.property.name, 'ref');
            if ( row ) out.push(row);
          } else if ( node.type === 'Identifier' && parent && ! ( parent.type === 'Property' && parent.key === node ) &&
                      ! ( parent.type === 'MemberExpression' && parent.property === node && ! parent.computed ) && this.local_(node, at, new Set()) ) {
            out.push({ start: node.start, end: node.end, local: true, declaration: parent.type === 'VariableDeclarator' && parent.id === node });
          }
          tree.children(node).forEach(function(c) { stack.push({ node: c, depth: item.depth + 1 }); });
        }
      } finally {
        this.world.memo = null;
      }
      return out;
    },

    function names(text, path, wanted) {
      /**
       * The rows of the names of the file that are in `wanted` (all of them when null), for
       * find references: what occurrences reads, keys of create(), strings and the
       * parameters FOAM fills. `call` marks what is called, `at` is its path.
       */
      this.nodesAt_(text, 0, path);
      var tree = require('../lib/read/tree'), out = [], at = [];
      var stack = [ { node: this.last_.root, depth: 0 } ];
      var has = function(n) { return ! wanted || wanted.has(n.endsWith('$') ? n.slice(0, -1) : n); };
      // `requires: [ 'a.B as C' ]`: this.C is a use of B.
      if ( wanted ) {
        var aliases = [];
        this.last_.models.forEach(function(m) {
          var keys = require('../lib/read/declarations').keys(m.node);
          var list = keys.get('requires') && keys.get('requires').value;
          ( list && list.elements || [] ).forEach(function(e) {
            var p = e && typeof e.value === 'string' && e.value.split(/\s+as\s+/);
            if ( p && p[1] && wanted.has(p[0].slice(p[0].lastIndexOf('.') + 1)) ) aliases.push(p[1]);
          });
        });
        if ( aliases.length ) { wanted = new Set(wanted); aliases.forEach(function(a) { wanted.add(a); }); }
      }
      var add = function(row, node) {
        if ( ! row ) return;
        var parent = at[at.length - 2], call = at[at.length - 1];
        row.call = !! parent && parent.type === 'CallExpression' && parent.callee === call;
        row.at = at.slice();
        out.push(row);
      };
      while ( stack.length ) {
        var item = stack.pop(), node = item.node;
        at.length = item.depth;
        at.push(node);
        var parent = at[at.length - 2], row = null;
        if ( node.type === 'MemberExpression' && ! node.computed ) {
          if ( has(node.property.name) ) {
            row = this.memberAccess_(at.concat(node.property));
            var model = row && row.why === 'this unknown' && this.modelAt_(at);
            if ( model && model.id ) row = this.memberRow_(node.property, model.id, node.property.name, 'ref');
            add(row, node);
          }
        } else if ( node.type === 'Property' && ! node.computed ) {
          var key = node.key.name || node.key.value;
          if ( has(String(key)) ) add(this.key_(at.concat(node.key)), node);
        } else if ( node.type === 'Literal' && typeof node.value === 'string' && node.value.length < 500 ) {
          var first = node.value.split(/\s/)[0];
          if ( has(first.slice(first.lastIndexOf('.') + 1)) || has(first.split('.')[0]) ) row = this.string_(at);
          if ( row ) add(row, node);
          else this.namedClasses_(at, has).forEach(function(r) { add(r, node); });
        } else if ( node.type === 'Identifier' && parent && /Function/.test(parent.type) && parent.params.indexOf(node) !== -1 && has(node.name) ) {
          add(this.filled_(at), node);
        }
        tree.children(node).forEach(function(c) { stack.push({ node: c, depth: item.depth + 1 }); });
      }
      return out;
    },

    function namedClasses_(path, has) {
      /** The rows of the classes a string names by short name: `of: 'X'`, or a type in `args: 'X x'`. */
      var node = path[path.length - 1], parent = path[path.length - 2];
      var prop = parent && parent.type === 'ArrayExpression' ? path[path.length - 3] : parent;
      if ( ! prop || prop.type !== 'Property' || prop.computed || prop === parent && prop.value !== node ) return [];
      var key = prop.key.name || prop.key.value, self = this, out = [];
      var add = function(written, start, end, typeKey) {
        var name = written.replace(/<.*>/, '').replace(/(\[\])+$|\.\.\.$/, '');
        var id = has(name.slice(name.lastIndexOf('.') + 1)) && self.shortClass_(name, path, typeKey);
        if ( id ) out.push({ start: start, end: end === undefined ? start + name.length : end, symbol: { id: id }, role: 'ref', sure: true });
      };
      var generic = this.JAVA_KEYS.indexOf(key) !== -1 && node.value.indexOf('<') !== -1;
      if ( key === 'args' || generic ) {
        // 'Context x, List<FObject> objs': all but the names, which end an argument.
        var raw = this.last_.text.slice(node.start + 1, node.end - 1), words = /[\w$.]+|[<>]/g, depth = 0, m;
        while ( ( m = words.exec(raw) ) ) {
          if ( m[0] === '<' ) depth++;
          else if ( m[0] === '>' ) depth--;
          else if ( generic || depth || ! /^\s*(,|$)/.test(raw.slice(words.lastIndex)) ) add(m[0], node.start + 1 + m.index, undefined, 'type');
        }
      } else if ( this.CLASS_KEYS.indexOf(key) !== -1 && node.value.indexOf('.') === -1 ) {
        // The row covers the quotes.
        add(node.value, node.start, node.end - ( node.value.length - node.value.replace(/(\[\])+$/, '').length ), key);
      }
      return out;
    },

    function shortClass_(name, path, key) {
      /** The class a short name means where it is written, or null. */
      if ( name.indexOf('.') !== -1 ) return this.world.classId(name);
      if ( key === 'class' ) return this.world.classId(name) || this.world.classId('foam.lang.' + name);
      // In a Java type, String and its like are Java's own unless imported.
      var jdk = this.JAVA_KEYS.indexOf(key) !== -1 && foam.parse.lsp.JavaBinder.JDK_NAMES.indexOf(name) !== -1;
      // An inner class sees what the class around it does.
      for ( var p = path, at ; ( at = this.modelAt_(p) ) ; p = path.slice(0, at.depth) ) {
        var model = this.last_.models.find(function(m) { return m.node.start === at.node.start; });
        var required = model.members.get(name), imports = model.javaImports || [];
        var written = required && required.kind === 'requires' ? required.target :
          imports.find(function(i) { return i.endsWith('.' + name); });
        if ( written ) return this.world.classId(written);
        if ( jdk ) continue;
        var pkgs = [ at.id, at.id.slice(0, Math.max(0, at.id.lastIndexOf('.'))) ]
          .concat(imports.filter(function(i) { return /^[\w.]+\.\*$/.test(i); }).map(function(i) { return i.slice(0, -2); }));
        for ( var i = 0 ; i < pkgs.length ; i++ ) {
          var id = this.world.classId(pkgs[i] ? pkgs[i] + '.' + name : name);
          if ( id ) return id;
        }
      }
      return jdk ? null : this.world.classId('foam.lang.' + name);
    },

    function filled_(path) {
      /** A parameter of an expression or slot(), which FOAM fills with the property of its name. */
      var node = path[path.length - 1], up = path[path.length - 3];
      if ( ! up ) return null;
      var call = up.type === 'CallExpression' && up.callee.property;
      if ( ! ( up.type === 'Property' && up.key.name === 'expression' || call && this.SAME_THIS_CALLS.indexOf(call.name) !== -1 ) ) return null;
      var model = this.modelAt_(path);
      if ( ! model || ! model.id ) return null;
      var row = this.memberRow_(node, model.id, node.name, 'ref');
      return row.sure ? row : null;
    },

    function inside_(path) {
      /** { id, member } of the method, listener, action or property whose body holds the path. */
      var model = this.modelAt_(path);
      if ( ! model || ! model.id ) return null;
      var rest = path.slice(model.depth + 1);
      var holder = rest[2], name = null;
      if ( ! holder ) return null;
      if ( holder.type === 'FunctionExpression' ) name = holder.id && holder.id.name;
      else if ( holder.type === 'ObjectExpression' ) {
        var n = require('../lib/read/declarations').keys(holder).get('name');
        name = n && n.value.value;
      } else if ( holder.type === 'Property' ) name = holder.key.name;
      return name ? { id: model.id, member: name } : null;
    },

    function nameAt(text, offset, path) {
      /**
       * What a name that at() gives no row is, as { kind, id }:
       * 'local' a variable or parameter, with the class written for it in `id` or null;
       * 'bound' a parameter FOAM fills with the property of that name;
       * 'declared' a member being written, or a string;
       * 'key' a key of some other object; 'other' anything else.
       */
      var nodes = this.nodesAt_(text, offset, path);
      var node = nodes[nodes.length - 1], parent = nodes[nodes.length - 2];
      if ( node.type === 'Literal' && typeof node.value === 'string' ) return { kind: 'declared' };
      if ( node.type !== 'Identifier' || ! parent ) return { kind: 'other' };
      if ( parent.type === 'MemberExpression' && parent.property === node && ! parent.computed ) return { kind: 'other' };
      var model = this.modelAt_(nodes);
      if ( parent.type === 'Property' && parent.key === node ) return { kind: 'key' };
      if ( /Function/.test(parent.type) && parent.id === node )
        return { kind: model && this.isMemberFunction_(nodes, nodes.length - 2, model) ? 'declared' : 'other' };
      for ( var i = nodes.length - 2 ; i >= 0 ; i-- ) {
        var fn = nodes[i];
        if ( ! /Function|Program/.test(fn.type) ) continue;
        var param = ( fn.params || [] ).some(function(p) { return p.type === 'Identifier' && p.name === node.name; });
        if ( ! param && ! this.declared_(fn, node.name) ) continue;
        var up = nodes[i - 1], call = up && up.type === 'CallExpression' && up.callee.property;
        if ( param && up && ( up.type === 'Property' && up.key.name === 'expression' || call && this.SAME_THIS_CALLS.indexOf(call.name) !== -1 ) )
          return { kind: 'bound' };
        var t = this.local_(node, nodes, new Set());
        return { kind: 'local', id: t && ( t.inst || t.cls ) || null };
      }
      return { kind: 'other' };
    },

    function row_(node, symbol, role, why) {
      return { start: node.start, end: node.end, symbol: symbol, role: role, sure: ! why, why: why };
    },

    function memberRow_(node, id, name, role) {
      // `x$` is the slot of the property x.
      if ( name.length > 1 && name.endsWith('$') ) name = name.slice(0, -1);
      var m = this.world.member(id, name);
      if ( m.state !== 'yes' ) return this.row_(node, { id: id, member: name }, role,
        m.state === 'no' ? 'no such member' : 'class not loaded');
      if ( m.kind === 'requires' ) {
        var target = this.world.classId(m.target);
        if ( target ) return this.row_(node, { id: target }, role);
      }
      return this.row_(node, { id: id, member: name }, role);
    },

    function memberAccess_(path) {
      var node = path[path.length - 1], expr = path[path.length - 2];
      var dotted = this.dotted_(expr, path);
      var whole  = dotted && this.world.classId(dotted);
      if ( whole ) return this.row_(node, { id: whole }, 'ref');
      var t = this.typeOf_(expr.object, path.slice(0, -2));
      if ( t ) return this.memberRow_(node, t.inst || t.cls, node.name, 'ref');
      // What else starts with a package's name is a package or a LIB, which is no member.
      if ( dotted && this.index.isPackageRoot(dotted.slice(0, dotted.indexOf('.'))) ) return null;
      var own = expr.object.type === 'ThisExpression' || expr.object.name === 'self';
      // `view.Foo`: a capitalized name with lower case letters is a short name of requires:.
      var why = own ? 'this unknown' : /^[A-Z].*[a-z]/.test(node.name) ? 'class name' : 'receiver unknown';
      return this.inferred_(node, this.row_(node, { member: node.name }, 'ref', why));
    },

    function inferred_(node, unknown) {
      /** The row from what the project says `obj` can be, else `unknown`. */
      var got = this.infer && this.infer.receiver(this.last_.path, this.last_.text, node.end);
      if ( ! got ) return unknown;
      var self = this;
      var rows = got.classes.map(function(id) { return self.memberRow_(node, id, node.name, 'ref'); })
        .filter(function(r) { return r.sure; });
      if ( got.sure && rows.length === 1 ) return rows[0];
      // Only an unknown receiver says more with this: the others have a fallback of their own.
      if ( unknown.why !== 'receiver unknown' ) return unknown;
      var why = got.why || ( rows.length > 1 ? 'one of several classes' : unknown.why );
      return this.row_(node, rows.length ? rows[0].symbol : unknown.symbol, 'ref', why);
    },

    function dotted_(expr, path) {
      /** 'a.b.C' of an expression written so from a name that no enclosing function declares, else null. */
      var parts = [];
      for ( ; expr.type === 'MemberExpression' && ! expr.computed ; expr = expr.object ) parts.unshift(expr.property.name);
      if ( expr.type !== 'Identifier' ) return null;
      var name = expr.name, self = this;
      var local = path.some(function(fn) {
        return /Function/.test(fn.type) &&
          ( fn.params.some(function(p) { return p.name === name; }) || !! self.declared_(fn, name) );
      });
      return local ? null : [ name ].concat(parts).join('.');
    },

    function string_(path) {
      var node = path[path.length - 1], parent = path[path.length - 2], value = node.value;
      var parts = value.split(/\s+as\s+/);
      var id    = parts[0].indexOf('.') !== -1 && this.world.classId(parts[0].trim());
      if ( id ) return this.row_(node, { id: id }, 'ref');

      // tableColumns: [ 'firstName' ]
      var list = path[path.length - 3];
      if ( parent.type === 'ArrayExpression' && list && list.type === 'Property' && this.NAME_LISTS.indexOf(list.key.name) !== -1 ) {
        var model = this.modelAt_(path);
        if ( model ) return this.memberRow_(node, model.id, parts[0].split('.')[0], 'ref');
      }
      return null;
    },

    function key_(path) {
      /** A key of the object that makes an instance: `X.create({ key: v })`. */
      var node = path[path.length - 1], object = path[path.length - 3], call = path[path.length - 4];
      if ( ! call || call.type !== 'CallExpression' || call.arguments[0] !== object ) return null;
      var c = call.callee;
      if ( c.type !== 'MemberExpression' || c.property.name !== 'create' ) return null;
      var t = this.typeOf_(c.object, path.slice(0, -3));
      return t && t.cls ? this.memberRow_(node, t.cls, node.name, 'ref') : null;
    },

    function modelAt_(path) {
      /** The innermost model whose object holds the position. */
      var models = this.last_.models;
      for ( var i = path.length - 1 ; i >= 0 ; i-- ) {
        var node = path[i];
        if ( node.type !== 'ObjectExpression' ) continue;
        var m = models.find(function(m) { return m.node.start === node.start; });
        if ( m ) return { id: m.refines || m.id, node: node, depth: i };
      }
      return null;
    },

    function thisType_(path) {
      /** The class of `this` at the end of `path`, or null when nothing fixes it. */
      var model = this.modelAt_(path);
      for ( var i = path.length - 1 ; i >= 0 ; i-- ) {
        var fn = path[i];
        if ( fn.type !== 'FunctionExpression' && fn.type !== 'FunctionDeclaration' ) continue;
        var up = path[i - 1];
        if ( model && model.id && this.isMemberFunction_(path, i, model) ) return { inst: model.id };
        if ( up.type === 'CallExpression' && up.arguments.indexOf(fn) !== -1 ) {
          var c = up.callee, name = c.type === 'MemberExpression' && c.property.name;
          if ( this.SAME_THIS_CALLS.indexOf(name) !== -1 && c.object.type !== 'CallExpression' ) return this.typeOf_(c.object, path.slice(0, i - 1));
          if ( up.arguments.some(function(a) { return a.type === 'ThisExpression'; }) ) return this.thisType_(path.slice(0, i));
          return null;
        }
        // fn.bind(this)
        var outer = path[i - 2];
        if ( up.type === 'MemberExpression' && up.property.name === 'bind' && outer && outer.type === 'CallExpression' &&
             outer.arguments[0] && outer.arguments[0].type === 'ThisExpression' ) return this.thisType_(path.slice(0, i));
        return null;
      }
      return null;
    },

    function isMemberFunction_(path, i, model) {
      /** Whether the function at path[i] is a method, listener, action or property hook of the model. */
      var rest = path.slice(model.depth + 1, i);
      var key  = function(n) { return n && n.type === 'Property' ? n.key.name || n.key.value : null; };
      var list = key(rest[0]);
      if ( [ 'methods', 'listeners', 'actions' ].indexOf(list) !== -1 ) {
        // methods: [ function f() {} ], [ { name: 'f', code: function() {} } ] or { f: function() {} }
        if ( rest.length === 2 ) return rest[1].type === 'ArrayExpression';
        var last = key(rest[rest.length - 1]);
        if ( rest.length === 3 && rest[1].type === 'ObjectExpression' ) return true;
        return rest.length === 4 && rest[1].type === 'ArrayExpression' && ( last === 'code' || last === 'isAvailable' || last === 'isEnabled' );
      }
      return list === 'properties' && rest.length === 4 && this.OBJECT_HOOKS.indexOf(key(rest[3])) !== -1;
    },

    function typeOf_(expr, path, opt_seen) {
      /** { inst: id } or { cls: id } where the class of an expression is written, else null. */
      var seen = opt_seen || new Set();
      if ( seen.has(expr) ) return null;
      seen.add(expr);
      switch ( expr.type ) {
        case 'ThisExpression': return this.thisType_(path);
        case 'Identifier':     return this.local_(expr, path, seen);
        case 'MemberExpression': {
          if ( expr.computed ) return null;
          var dotted = this.dotted_(expr, path), id = dotted && this.world.classId(dotted);
          if ( id ) return { cls: id };
          var t = this.typeOf_(expr.object, path, seen);
          if ( ! t ) return null;
          var name = expr.property.name;
          if ( t.inst ) return this.world.valueType(t.inst, name);
          var m = this.world.member(t.cls, name);
          return m.state === 'yes' && m.kind === 'values' ? { inst: t.cls } : null;
        }
        case 'CallExpression': {
          var c = expr.callee;
          if ( c.type !== 'MemberExpression' ) return null;
          var owner = this.typeOf_(c.object, path, seen);
          if ( ! owner ) return null;
          if ( c.property.name === 'create' && owner.cls ) return { inst: owner.cls };
          return owner.inst && /^(f?clone|copyFrom)$/.test(c.property.name) ? owner : null;
        }
      }
      return null;
    },

    function local_(ident, path, seen) {
      /** The written class of a variable or parameter, from the nearest function that declares it. */
      var name = ident.name;
      for ( var i = path.length - 1 ; i >= 0 ; i-- ) {
        var node = path[i];
        if ( ! /Function|Program/.test(node.type) ) continue;
        var param = ( node.params || [] ).find(function(p) { return p.type === 'Identifier' && p.name === name; });
        if ( param ) return this.argType_(name, path.slice(0, i + 1));
        var found = this.declared_(node, name);
        if ( ! found ) continue;
        if ( found.writes.length !== 1 ) return null;
        return this.typeOf_(found.writes[0], path.slice(0, i + 1), seen);
      }
      return null;
    },

    function declared_(fn, name) {
      /** { writes: [ value ] } when `fn` itself declares `name`, else null. */
      var names = this.scopes_.get(fn);
      if ( ! names ) this.scopes_.set(fn, names = this.scan_(fn));
      var found = names.get(name);
      return found && found.declared ? found : null;
    },

    function scan_(fn) {
      /** name → { declared, writes } for the names `fn` declares or assigns. */
      var tree = require('../lib/read/tree');
      var names = new Map(), stack = [ { node: fn.body || fn, inner: false } ];
      var of = function(name) {
        var n = names.get(name);
        if ( ! n ) names.set(name, n = { declared: false, writes: [] });
        return n;
      };
      while ( stack.length ) {
        var item = stack.pop(), node = item.node, inner = item.inner;
        if ( node.type === 'VariableDeclarator' && ! inner ) {
          var n = of(node.id.name);
          n.declared = true;
          if ( node.init ) n.writes.push(node.init);
        }
        if ( node.type === 'AssignmentExpression' && node.left.type === 'Identifier' ) of(node.left.name).writes.push(node.right);
        if ( /Function/.test(node.type) ) inner = true;
        tree.children(node).forEach(function(c) { stack.push({ node: c, inner: inner }); });
      }
      return names;
    },

    function argType_(name, path) {
      /** The type written in `args:` for a parameter of the method at the end of `path`. */
      var decl = require('../lib/read/declarations');
      var args = null;
      var holder = path[path.length - 3];
      if ( holder && holder.type === 'ObjectExpression' ) {
        var keys = decl.keys(holder);
        args = keys.get('args') && keys.get('args').value;
      }
      var type = null;
      if ( args && args.type === 'ArrayExpression' ) {
        args.elements.forEach(function(el) {
          if ( ! el || el.type !== 'ObjectExpression' ) return;
          var k = decl.keys(el);
          if ( k.get('name') && decl.str(k.get('name').value) === name && k.get('type') ) type = decl.str(k.get('type').value);
        });
      } else if ( args && decl.str(args) ) {
        decl.str(args).split(',').forEach(function(a) {
          var p = a.trim().split(/\s+/);
          if ( p.length === 2 && p[1] === name ) type = p[0];
        });
      }
      if ( type === 'DAO' ) type = 'foam.dao.DAO';
      var id = type && type.indexOf('.') !== -1 && this.world.classId(type);
      return id ? { inst: id } : null;
    },

    function place(symbol) {
      /** { path, line, character, length } where a symbol is written, or null. */
      if ( symbol.member ) {
        var m = this.world.member(symbol.id, symbol.member);
        return m.state === 'yes' ? { path: m.file.path, line: m.line, character: m.column, length: m.name.length } : null;
      }
      var found = this.world.modelsOf(symbol.id).find(function(d) { return ! d.model.refines; });
      return found ? { path: found.file.path, line: found.model.line, character: 0, length: 0 } : null;
    }
  ]
});
