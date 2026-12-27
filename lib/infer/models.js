/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// A foam.CLASS call: what FOAM passes to the functions written in the model, and what
// the model says its properties hold. Methods of the Evaluator (./file.js).

var decl = require('../read/declarations');
var idOf = require('./classes').idOf;
var str = decl.str, keys = decl.keys;
var own = Object.prototype.hasOwnProperty;

// Property hooks FOAM calls with the object as `this`.
var ON_OBJECT = /^(factory|expression|preSet|postSet|adapt|getter|setter|validateObj|isAvailable|isEnabled|visibility|createVisibility|updateVisibility|readVisibility|code|assertValue)$/;
// Hooks called with the old value, the new one and the property.
var WITH_PROPERTY = /^(preSet|postSet|adapt)$/;
// Hooks whose parameters are named after properties.
var BY_NAME = /^(isAvailable|isEnabled|expression|validateObj|visibility|createVisibility|updateVisibility|readVisibility|isEnabledSlot|isFramed)$/;
// Hooks FOAM calls with an element as `this`, and what it hands them.
var ON_ELEMENT = { tableCellFormatter: [ 'value', 'me', 'axiom' ], tableHeaderFormatter: [ 'axiom' ],
  labelFormatter: [ 'me', 'axiom' ], supportingLabel: [ 'me', 'axiom' ] };
var NOT_CODE = /^(package|name|extends|implements|requires|imports|documentation|css|messages|javaImports|topics)$|^java/;

function isFunction(n) {
  return !! n && ( n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression' );
}

module.exports = {
  declaration: function(type, object, env) {
    if ( type === 'POM' ) return;
    if ( type === 'SCRIPT' ) {
      var code = keys(object).get('code');
      if ( code && isFunction(code.value) ) this.body(code.value, this.nameOf(code.value), env, 0, []);
      return;
    }
    this.model(type, object, env, '');
  },

  model: function(type, object, env, outer) {
    var self = this, T = this.T, k = keys(object);
    var id = idOf(type, k, outer);
    if ( type === 'RELATIONSHIP' ) {
      object.properties.forEach(function(p) { if ( p.value ) self.ev(p.value, env); });
      return;
    }
    if ( ! id ) return;
    if ( k.get('refines') ) id = this.classes.full(id) || id;
    var live = this.classes.has(id);
    // What the model's functions share.
    var model = this.scope({ v: env.v.copy(), up: env.up, id: env.id, re: env.re,
      self: live && type !== 'LIB' ? T.of('s', id) : 0, cls: id });
    object.properties.forEach(function(p) {
      if ( p.type === 'Property' && ! p.computed ) self.modelKey(self.keyName(p), p, id, model);
    });
  },

  modelKey: function(key, p, id, env) {
    var self = this, v = p.value;
    var items = v.type === 'ArrayExpression' ? v.elements.filter(Boolean) : [];
    if ( p.method ) return this.body(v, this.nameOf(v), env, env.self, []);
    switch ( key ) {
      case 'exports': return items.forEach(function(e) { self.export_(str(e), id, env); });
      case 'methods': case 'listeners':
        if ( v.type === 'ObjectExpression' ) {
          return v.properties.forEach(function(q) { if ( isFunction(q.value) ) self.method(q.value, self.keyName(q), id, env); });
        }
        return items.forEach(function(e) { self.methodItem(e, id, env); });
      case 'properties': return items.forEach(function(e) { if ( e.type === 'ObjectExpression' ) self.propertyModel(e, id, env); });
      case 'actions': return items.forEach(function(e) { self.action(e, env); });
      case 'constants':
        if ( v.type === 'ObjectExpression' ) return v.properties.forEach(function(q) { self.constant(self.keyName(q), q.value, id, env); });
        return items.forEach(function(e) {
          if ( e.type !== 'ObjectExpression' ) return self.constant(null, e, id, env);
          var k = keys(e);
          self.constant(k.get('name') && str(k.get('name').value), k.get('value') ? k.get('value').value : e, id, env);
        });
      case 'classes': return items.forEach(function(e) { if ( e.type === 'ObjectExpression' ) self.model('CLASS', e, env, id); });
    }
    if ( NOT_CODE.test(key) ) return;
    var self_ = env.self;
    env.self = 0;
    this.ev(v, env);
    this.drain(env);
    env.self = self_;
  },

  // exports: [ 'a', 'a as b', 'as me' ]
  export_: function(text, id, env) {
    if ( ! text ) return;
    var parts = text.trim().split(/\s+as\s+|^as\s+/);
    var from = /^as\s/.test(text.trim()) ? null : parts[0].replace(/^this\./, '');
    var t = from ? this.path(env.self, from.split('.')) : this.inst(id);
    this.write('E:' + parts[parts.length - 1], t);
    if ( parts[parts.length - 1] === 'data' ) this.put('X:data', id, t);
  },

  methodItem: function(e, id, env) {
    if ( isFunction(e) ) {
      if ( e.id ) this.method(e, e.id.name, id, env);
      return;
    }
    if ( e.type !== 'ObjectExpression' ) return;
    var k = keys(e), code = k.get('code') && k.get('code').value, name = k.get('name') && str(k.get('name').value);
    if ( ! isFunction(code) ) return;
    if ( name ) this.method(code, name, id, env);
    else this.body(code, this.nameOf(code), env, env.self, []);
  },

  method: function(fn, name, id, env) {
    var self = this, f = this.classes.find(id, name), args = f && f.m.args || [];
    var given = fn.params.map(function(p, i) {
      return self.within(args[i] ? self.typed(args[i][0]) : 0, self.paramOf(id, name, i));
    });
    var lib = this.classes.kind(id) === 'LIB';
    var r = this.body(fn, this.nameOf(fn), env, lib ? 0 : env.self, given, { cls: id, m: name });
    if ( ! r ) return;
    this.write('R:' + id + '.' + name, r);
    if ( ! lib ) this.put('RS:' + name, id, r);
  },

  constant: function(name, value, id, env) {
    var t = this.ev(value, env);
    this.drain(env);
    if ( name ) this.write('K:' + id + '.' + name, t);
  },

  action: function(e, env) {
    var self = this;
    var context = function() { return self.T.of('x', ''); };
    if ( isFunction(e) ) return this.body(e, this.nameOf(e), env, env.self, [ context() ]);
    if ( e.type !== 'ObjectExpression' ) return;
    e.properties.forEach(function(q) {
      if ( q.type !== 'Property' ) return;
      var key = self.keyName(q), fn = q.value;
      if ( ! isFunction(fn) ) {
        if ( key !== 'name' ) { self.ev(fn, env); self.drain(env); }
        return;
      }
      var given = key === 'code' ? [ context() ] : self.byName(fn, env.self);
      self.body(fn, self.nameOf(fn), env, env.self, given);
    });
  },

  // Parameters named after properties of the object: function(data$name) {}.
  byName: function(fn, t) {
    var self = this;
    return fn.params.map(function(p) { return p.type === 'Identifier' ? self.path(t, p.name.split('$')) : 0; });
  },

  propertyModel: function(object, id, env) {
    var self = this, k = keys(object), name = k.get('name') && str(k.get('name').value);
    if ( ! name ) return;
    var live = this.classes.has(id);
    var isProperty = live && this.classes.isA(id, 'foam.lang.Property');
    var value = live ? this.valueOf_(id, name) : 0;
    var p = live && this.classes.property(id, name);
    var axiom = p && this.inst(this.classes.full(p.cls) || 'foam.lang.Property') || 0;
    object.properties.forEach(function(q) {
      if ( q.type !== 'Property' ) return;
      var key = self.keyName(q), v = q.value;
      if ( key === 'name' || key === 'class' || key === 'documentation' ) return;
      if ( ! isFunction(v) ) {
        var t = self.ev(v, env);
        self.drain(env);
        if ( key === 'value' ) self.put('P:' + name, id, t);
        if ( key === 'view' ) self.viewData(t, value);
        return;
      }
      var r = self.hook(key, v, { name: name, isProperty: isProperty, value: value, axiom: axiom, object: env.self,
        me: self.inst(live ? id : null) }, env);
      if ( /^(factory|expression|getter|adapt|preSet)$/.test(key) ) self.put('P:' + name, id, r);
      if ( key === 'view' ) self.viewData(r, value);
    });
  },

  // A function of a property, run with the `this` and the arguments FOAM gives it.
  hook: function(key, fn, p, env) {
    var given = [], self = ON_OBJECT.test(key) ? p.object : 0;
    var context = this.T.of('x', '');
    if ( BY_NAME.test(key) ) given = this.byName(fn, p.object);
    else if ( WITH_PROPERTY.test(key) ) given = [ p.value, p.value, p.axiom ];
    else if ( key === 'setter' ) given = [ p.value ];
    else if ( key === 'view' ) given = [ 0, context ];
    else if ( own.call(ON_ELEMENT, key) ) {
      given = ON_ELEMENT[key].map(function(k) { return p[k]; });
      self = this.inst('foam.u2.Element');
    }
    // A function held as a value is called on what holds it. A hook that a Property class
    // holds so is called as the hook: on an element, or on the object with the property.
    else if ( key === 'value' ) {
      self = ! p.isProperty ? p.object : own.call(ON_ELEMENT, p.name) ? this.inst('foam.u2.Element') :
        ON_OBJECT.test(p.name) ? 0 : p.object;
      if ( p.isProperty && WITH_PROPERTY.test(p.name) ) given = [ 0, 0, p.me ];
    }
    else if ( ! self ) self = p.axiom;
    return this.body(fn, this.nameOf(fn), env, self, given);
  },

  // A property's view gets the property's value as its data.
  viewData: function(view, value) {
    var self = this;
    this.T.each(view, function(a) { if ( a.k === 'v' || a.k === 'c' ) self.put('P:data', a.id, value); });
  }
};
