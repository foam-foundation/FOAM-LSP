/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What a value is, from the declarations and the facts: a declared property, a name the
// context holds, a member read on a value. Methods of the Evaluator (./file.js).

var isObject = require('./types').isObject;

var PSLOT = 'foam.lang.internal.PropertySlot';

// Property classes whose value is one kind of thing, which no assignment changes.
var PLAIN = [ [ 'foam.lang.String', 'String' ], [ 'foam.lang.Boolean', 'Boolean' ], [ 'foam.lang.Int', 'Number' ],
  [ 'foam.lang.Float', 'Number' ], [ 'foam.lang.Date', 'Date' ], [ 'foam.lang.DateTime', 'Date' ] ];

module.exports = {
  inst: function(id, el) { return id ? this.T.of('i', id, el) : 0; },

  lib: function(name) { return this.T.of('l', name); },

  arr: function(t) { return this.T.of('a', '', this.T.plain(t)); },

  promise: function(t) {
    var T = this.T;
    var held = T.map(T.plain(t), function(a, i) { return a.k === 'p' ? a.el : T.single(i); });
    return T.of('p', '', held || ( t === 1 ? 1 : 0 ));
  },

  unpromise: function(t) {
    var T = this.T;
    return t === 1 ? 1 : T.map(t, function(a, i) { return a.k === 'p' ? a.el : T.single(i); });
  },

  slot: function(t, id) { return this.inst(id || 'foam.lang.ExpressionSlot', this.T.plain(t)); },

  dao: function(el) { return this.inst('foam.dao.DAO', this.T.plain(el)); },

  // What may be told about another file: no library object but a string or a plain one.
  fact: function(t) {
    return this.T.keep(this.T.plain(t), function(a) { return a.k !== 'l' || a.id === 'String' || a.id === 'Object'; }) ||
      ( t === 1 ? 1 : 0 );
  },

  write: function(key, t) { this.facts.write(key, this.fact(t)); },

  read: function(key) { return this.facts.read(key); },

  // A fact about a member, told at the class of the object it was seen on.
  put: function(name, id, t) {
    // Every class has FObject's members: what one of them is told says nothing. Nor does a
    // property that Element does not have, on an element of a class not known.
    if ( id === 'foam.lang.FObject' && this.unit.rel.indexOf('/FObject.js') === -1 ) return;
    if ( id === 'foam.u2.Element' && name.startsWith('P:') && ! this.classes.find(id, name.slice(2)) ) return;
    this.facts.writeAt(name, id, this.fact(t));
  },

  home: function(id, name) { var f = this.classes.find(id, name); return f && f.owner; },

  // What the call sites of a method named `m` hand to argument `i`, those that can reach
  // the method of class `d`.
  paramOf: function(d, m, i) {
    var self = this;
    return this.facts.gather('A:' + m + '#' + i, function(x) {
      return self.classes.isA(d, x) || self.classes.isA(x, d) && self.home(x, m) === d;
    });
  },

  returnOf: function(c, m) {
    var self = this, d = this.home(c, m);
    var t = d ? this.read('R:' + d + '.' + m) : 0;
    return t || this.facts.gather('RS:' + m, function(x) { return self.classes.isA(x, c); });
  },

  // { t, shut } of a declared property, `shut` when no assignment changes what it holds.
  declared: function(c, n) {
    var classes = this.classes, p = classes.property(c, n);
    if ( ! p ) return null;
    var k = classes.full(p.cls) || 'foam.lang.Property';
    var of = p.of && classes.full(p.of);
    var is = function(x) { return classes.isA(k, x); };
    if ( k === 'foam.dao.OneToManyRelationshipProperty' || is('foam.dao.DAOProperty') ) {
      var to = classes.full(p.target) || classes.full(p.targetModel) ||
        ( of !== 'foam.lang.FObject' && of !== 'foam.dao.DAO' ? of : null );
      return { t: this.dao(this.inst(to)), shut: false };
    }
    if ( is('foam.dao.ManyToManyRelationshipProperty') ) {
      return { t: this.inst('foam.dao.ManyToManyRelationship', this.inst(classes.full(p.targetModel))), shut: true };
    }
    if ( is('foam.mlang.ExprProperty') ) return { t: this.T.join(this.inst('foam.mlang.Expr'), this.inst('foam.lang.Property')), shut: false };
    if ( is('foam.lang.Reference') ) return { t: this.lib('String'), shut: true };
    if ( is('foam.lang.FObjectArray') ) return { t: this.arr(of === 'foam.lang.FObject' ? 0 : this.inst(of)), shut: false };
    if ( is('foam.lang.Enum') ) return { t: this.inst(of), shut: true };
    if ( is('foam.lang.FObjectProperty') ) return { t: of === 'foam.lang.FObject' ? 0 : this.inst(of), shut: false };
    var plain = PLAIN.find(function(x) { return is(x[0]); });
    if ( plain ) return { t: this.lib(plain[1]), shut: true };
    if ( is('foam.lang.StringArray') ) return { t: this.arr(this.lib('String')), shut: true };
    return { t: 0, shut: false };
  },

  valueOf_: function(c, n) {
    var self = this, d = this.declared(c, n), t = d ? d.t : 0;
    if ( d && d.shut ) return t;
    return this.within(t, this.facts.gather('P:' + n, function(x) { return self.classes.isA(c, x); }));
  },

  // `t` with what else is told, but no object of a class outside what `t` already is.
  within: function(t, more) {
    var classes = this.classes, T = this.T, declared = [];
    T.each(t, function(a) { if ( isObject(a) && a.id !== 'foam.lang.FObject' ) declared.push(a.id); });
    if ( ! declared.length ) return T.join(t, more);
    return T.join(t, T.keep(more, function(a) {
      return ! isObject(a) || a.k !== 'w' && declared.some(function(d) { return classes.isA(a.id, d); });
    }));
  },

  fromContext: function(n) {
    var s = Object.prototype.hasOwnProperty.call(this.services, n) && this.services[n];
    var t = 0;
    if ( /DAO$/.test(n) || s && s.of ) t = this.dao(this.inst(s && this.classes.full(s.of)));
    else if ( s && s.client ) t = this.inst(this.classes.full(s.client));
    return this.within(t, this.read('E:' + n));
  },

  // The type a written type name means (`args: 'Context x, foam.x.Y[] ys'`).
  typed: function(text) {
    var r = text && this.classes.typeName(text);
    if ( ! r || /^(void|any|object)$/i.test(r.id) ) return 0;
    var t = this.T.of(r.k, r.id);
    return r.array ? this.arr(t) : t;
  },

  // The member `n` of every value of `t`. `out` collects the classes that declare it.
  member: function(t, n, out) {
    if ( t < 2 ) return 0;
    var self = this;
    return this.T.map(t, function(a) {
      switch ( a.k ) {
        case 'i': case 's': case 'w': return self.objectMember(a, n, out);
        case 'c': return self.classMember(a.id, n, out);
        case 'n': return self.spaceMember(a.id, n, out);
        case 'o': return self.T.join(self.read('O:' + a.id + '.' + n), self.read('O:' + a.id + '.*'));
        case 'v': return n === 'class' ? self.lib('String') : 0;
        case 'x': return n === 'lookup' || n === 'createSubContext' ? self.T.of('m', 'x#' + n) : self.fromContext(n);
        case 'a': return n === 'length' ? self.lib('Number') : 0;
      }
      return 0;
    });
  },

  objectMember: function(a, n, out) {
    var c = a.id, classes = this.classes, T = this.T;
    var isSlot = n.length > 1 && n.endsWith('$'), name = isSlot ? n.slice(0, -1) : n;
    if ( out ) {
      if ( classes.find(c, name) ) out.push({ id: c, owner: this.home(c, name), wide: a.k === 'w' });
      else classes.missed.add(name);
    }
    if ( n === 'cls_' ) return T.of('c', c);
    if ( /^__(subC|c)ontext__$/.test(n) ) return T.of('x', '');
    var short = classes.classNames(c)[n];
    if ( short ) return T.of('c', short);
    if ( isSlot ) return this.slot(this.valueOf_(c, name), PSLOT);
    if ( n.endsWith('$proxy') ) return this.inst('foam.dao.ProxyDAO', T.el(this.valueOf_(c, n.slice(0, -6)), 'i'));
    if ( n === 'prototype' ) return 0;
    if ( n.endsWith('$find') ) {
      var p = classes.property(c, n.slice(0, -5));
      if ( p && p.of && classes.isA(classes.full(p.cls), 'foam.lang.Reference') ) return this.promise(this.inst(classes.full(p.of)));
    }
    if ( n === 'array' && classes.isA(c, 'foam.dao.ArraySink') ) return this.arr(a.el);
    if ( n === 'value' && classes.isA(c, 'foam.lang.Slot') ) return a.el;
    if ( n === 'dao' && c === 'foam.dao.ManyToManyRelationship' ) return this.dao(a.el);

    var f = classes.find(c, n), self = this;
    if ( ! f ) return this.facts.gather('P:' + n, function(y) { return classes.isA(c, y); });
    if ( f.alias && ( f.m.k === 'property' || f.m.k === 'action' ) ) return this.axiomOf(c, f);
    switch ( f.m.k ) {
      case 'property': return this.valueOf_(c, f.name);
      case 'import':   return T.join(this.fromContext(f.m.key || n), this.facts.gather('P:' + n, function(y) { return classes.isA(c, y); }));
      case 'value':    return this.inst(c);
      case 'constant': return this.read('K:' + f.owner + '.' + f.name);
      case 'message':  return this.lib('String');
    }
    return T.of('m', c + '#' + n);
  },

  // FOO_BAR on a class is the property or action fooBar itself.
  axiomOf: function(c, f) {
    if ( f.m.k === 'action' ) return this.inst('foam.lang.Action');
    var p = this.classes.property(c, f.name);
    return this.inst(this.classes.full(p && p.cls) || 'foam.lang.Property');
  },

  classMember: function(id, n, out) {
    var classes = this.classes, f = classes.find(id, n);
    if ( out && f ) out.push({ id: id, owner: f.owner, wide: false });
    else if ( out ) classes.missed.add(n);
    if ( n === 'id' || n === 'name' ) return this.lib('String');
    if ( n === 'model_' ) return this.inst('foam.lang.Model');
    if ( n === 'prototype' ) return this.inst(id);
    if ( n === '__proto__' ) return this.T.of('c', classes.superOf(id) || id);
    if ( f && f.alias && ( f.m.k === 'property' || f.m.k === 'action' ) ) return this.axiomOf(id, f);
    if ( f && f.m.k === 'value' ) return this.inst(id);
    if ( f && f.m.k === 'constant' ) return this.read('K:' + f.owner + '.' + f.name);
    if ( n === 'VALUES' ) return this.arr(this.inst(id));
    // A static assigned after the declaration: foam.x.Y.EMPTY = ...
    return f ? 0 : this.read('K:' + id + '.' + n);
  },

  // `foam.util.x`: a class, a function of a LIB, or a longer package name.
  spaceMember: function(space, n, out) {
    var classes = this.classes, full = space + '.' + n;
    var lib = classes.kind(space) === 'LIB' && classes.find(space, n);
    if ( out && lib ) out.push({ id: space, owner: space, wide: false });
    if ( classes.has(full) ) return this.T.of(classes.kind(full) === 'LIB' ? 'n' : 'c', full);
    if ( lib ) return this.T.of('m', space + '#' + n);
    return classes.isNamespace(full) ? this.T.of('n', full) : 0;
  }
};
