/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What a call hands to the functions it is given, and what it returns. Methods of the
// Evaluator (./file.js).

var isObject = require('./types').isObject;
var str = require('../read/declarations').str;

var ARRAY_CALLBACKS = /^(forEach|map|filter|find|findLast|some|every|flatMap|findIndex)$/;
var SAME_OBJECT = /^(clone|shallowClone|copyFrom)$/;
var DAO_CALLS = /^(select|find|put|remove|where|orderBy|limit|skip|inX|removeAll|listen)$/;
var FLUENT = /^(attrs|style|startContext|endContext|addClass|addClasses|enableClass|setID|br)$/;

module.exports = {
  // Hands a function value its arguments and its `this`.
  give: function(f, params, self) {
    var me = this;
    this.T.each(f, function(a) {
      if ( a.k === 'f' ) {
        params.forEach(function(p, i) { if ( p ) me.write('AF:' + a.id + '#' + i, p); });
        if ( self ) me.write('TF:' + a.id, self);
      } else if ( a.k === 'm' ) {
        var i = a.id.indexOf('#');
        params.forEach(function(p, j) { if ( p ) me.put('A:' + a.id.slice(i + 1) + '#' + j, a.id.slice(0, i), p); });
      }
    });
  },

  result: function(f) {
    var me = this, r = 0;
    this.T.each(f, function(a) {
      if ( a.k === 'f' ) r = me.T.join(r, me.read('RF:' + a.id));
      else if ( a.k === 'm' ) {
        var i = a.id.indexOf('#');
        r = me.T.join(r, me.returnOf(a.id.slice(0, i), a.id.slice(i + 1)));
      }
    });
    return r;
  },

  // Parameters named after properties: slot(function(a, b$c) {}).
  named: function(f, from) {
    var me = this;
    this.T.each(f, function(a) {
      var fn = a.k === 'f' && me.unit.functions.get(a.id);
      if ( fn ) fn.params.forEach(function(p, i) {
        if ( p.type !== 'Identifier' ) return;
        var t = me.path(from, p.name.split('$'));
        if ( t ) me.write('AF:' + a.id + '#' + i, t);
      });
    });
  },

  // What the class of `t` exports as `data`.
  exported: function(t) {
    var me = this;
    return this.T.map(t, function(a) {
      return isObject(a) ? me.facts.gather('X:data', function(c) { return me.classes.isA(a.id, c); }) : 0;
    });
  },

  // `names` read one after the other from `t`.
  path: function(t, names) {
    var me = this;
    return names.reduce(function(at, n) { return n ? me.member(at, n) : at; }, t);
  },

  // The keys of an object literal become properties of the class made with it.
  keysInto: function(t, cls) {
    var me = this;
    this.T.each(t, function(a) {
      if ( a.k !== 'o' ) return;
      me.facts.keysOf(a.id).forEach(function(k) {
        if ( k === 'class' ) return;
        var value = me.read('O:' + a.id + '.' + k);
        if ( k.endsWith('$') ) me.put('P:' + k.slice(0, -1), cls, me.T.el(value, 'i'));
        else me.put('P:' + k, cls, value);
      });
    });
  },

  // X.create(args): what args say about what the new object holds.
  created: function(c, args) {
    var me = this, T = this.T, el = 0;
    T.each(args, function(a) {
      if ( a.k !== 'o' ) return;
      T.each(me.read('O:' + a.id + '.of'), function(b) { if ( b.k === 'c' ) el = T.join(el, me.inst(b.id)); });
      if ( me.classes.isA(c, 'foam.dao.DAO') ) {
        T.each(me.read('O:' + a.id + '.delegate'), function(b) { if ( b.k === 'i' ) el = T.join(el, b.el); });
      }
      T.each(me.read('O:' + a.id + '.array'), function(b) { if ( b.k === 'a' ) el = T.join(el, b.el); });
    });
    this.keysInto(args, c);
    return this.inst(c, el);
  },

  // The element a spec makes, as start(), tag() and createView() take it.
  fromSpec: function(t, args) {
    var me = this, classes = this.classes, r = 0;
    this.T.each(t, function(a) {
      if ( a.k === 'c' || a.k === 'v' ) {
        if ( classes.isA(a.id, 'foam.lang.Property') ) return;
        if ( args ) me.keysInto(args, a.id);
        r = me.T.join(r, me.inst(a.id));
      } else if ( isObject(a) && classes.isA(a.id, 'foam.u2.Element') ) r = me.T.join(r, me.inst(a.id));
    });
    return r || this.inst('foam.u2.Element');
  },

  classNamed: function(node) {
    var id = node && this.classes.full(str(node));
    return id ? this.T.of('c', id) : 0;
  },

  // x.start(..)...end() is what stood before the matching start().
  beforeStart: function(call, env) {
    var depth = 1, e = call.callee.object;
    while ( e && e.type === 'CallExpression' && e.callee.type === 'MemberExpression' ) {
      var m = e.callee.property.name;
      if ( m === 'end' ) depth++;
      else if ( m === 'start' && --depth === 0 ) return env.seen.get(e.callee.object) || 0;
      e = e.callee.object;
    }
    return 0;
  },

  // A call, after its arguments: `ft` what is called, `rt` the object it is called on,
  // `m` the name. Arguments are handed over first, then the waiting function bodies run,
  // then what they return is read (`later`).
  call: function(c, env) {
    var me = this, T = this.T;
    c.done = 0;
    c.after = [];
    c.add = function(t) { c.done = T.join(c.done, t); };
    c.later = function(f) { c.after.push(f); };
    T.each(c.rt, function(r, i) { me.callOn(r, T.single(i), c, env); });
    T.each(c.ft, function(f) {
      if ( f.k === 'f' ) {
        me.give(T.of('f', f.id), c.args, 0);
        c.later(function() { return me.read('RF:' + f.id); });
      } else if ( f.k === 'r' ) me.write('Q:' + f.id, c.args[0] || 0);
    });
    if ( c.m === 'call' || c.m === 'apply' || c.m === 'bind' ) this.callApply(c);
    this.drain(env);
    c.after.forEach(function(f) { c.add(f() || 0); });
    return c.done;
  },

  callApply: function(c) {
    var me = this, T = this.T;
    T.each(c.rt, function(f) {
      if ( f.k === 'f' ) {
        me.give(T.of('f', f.id), c.m === 'apply' ? [] : c.args.slice(1), c.args[0] || 0);
        c.later(function() { return c.m === 'bind' ? T.of('f', f.id) : me.read('RF:' + f.id); });
      } else if ( f.k === 'm' && c.m === 'bind' ) c.add(T.of('m', f.id));
    });
  },

  callOn: function(r, one, c, env) {
    switch ( r.k ) {
      case 'a': return this.callOnArray(r, one, c, env);
      case 'p': return this.callOnPromise(r, one, c);
      case 'l':
        if ( r.id === 'String' ) c.add(/^(split|match)$/.test(c.m) ? this.arr(this.lib('String')) :
          /^(indexOf|length|search)$/.test(c.m) ? this.lib('Number') : this.lib('String'));
        else if ( r.id === 'Date' && /^get/.test(c.m) ) c.add(this.lib('Number'));
        return;
      case 'x': return this.callOnContext(c);
      case 'v': if ( c.m === 'toE' || c.m === 'create' ) c.add(this.inst(r.id)); return;
      case 'c': return this.callOnClass(r, c);
      case 'n': return this.callOnSpace(r, c);
      case 'i': case 's': case 'w': return this.callOnObject(r, one, c, env);
    }
  },

  callOnArray: function(r, me_, c, env) {
    var self = this, T = this.T, a0 = c.args[0] || 0;
    if ( ARRAY_CALLBACKS.test(c.m) ) {
      this.give(a0, [ r.el, this.lib('Number'), me_ ]);
      c.later(function() {
        if ( c.m === 'map' ) return self.arr(self.result(a0));
        if ( c.m === 'flatMap' ) return T.map(self.result(a0), function(a) { return a.k === 'a' ? self.arr(a.el) : 0; });
        if ( c.m === 'find' || c.m === 'findLast' ) return r.el;
        return c.m === 'filter' ? me_ : 0;
      });
    } else if ( /^(slice|concat|reverse|sort|splice)$/.test(c.m) ) {
      if ( c.m === 'sort' ) this.give(a0, [ r.el, r.el ]);
      if ( c.m === 'concat' ) c.add(T.map(a0, function(x) { return x.k === 'a' ? self.arr(x.el) : 0; }));
      c.add(me_);
    } else if ( /^(pop|shift|at)$/.test(c.m) ) c.add(r.el);
    else if ( /^(push|unshift)$/.test(c.m) ) {
      var t = c.args.reduce(function(x, y) { return T.join(x, y); }, 0);
      if ( c.nodes[0] ) this.pushTo(c.node.callee.object, this.arr(t), env);
    } else if ( c.m === 'reduce' ) {
      var start = c.args[1] || 0;
      this.give(a0, [ start, r.el, this.lib('Number') ]);
      c.later(function() {
        var out = self.result(a0);
        self.give(a0, [ out ]);
        return T.join(out, start);
      });
    } else if ( c.m === 'join' ) c.add(this.lib('String'));
  },

  callOnPromise: function(r, me_, c) {
    var self = this, a0 = c.args[0] || 0;
    if ( c.m === 'then' ) {
      this.give(a0, [ r.el ]);
      c.later(function() { return self.promise(self.result(a0)); });
    } else if ( c.m === 'catch' || c.m === 'finally' ) c.later(function() { return me_; });
  },

  callOnContext: function(c) {
    var self = this;
    if ( c.m === 'lookup' ) { c.add(this.classNamed(c.nodes[0])); return; }
    if ( c.m !== 'createSubContext' ) return;
    this.T.each(c.args[0] || 0, function(o) {
      if ( o.k === 'o' ) self.facts.keysOf(o.id).forEach(function(k) { self.write('E:' + k, self.read('O:' + o.id + '.' + k)); });
    });
    c.add(this.T.of('x', ''));
  },

  callOnClass: function(r, c) {
    var self = this, m = c.m, a0 = c.args[0] || 0;
    if ( m === 'create' || m === 'tag' ) c.add(this.created(r.id, a0));
    else if ( m === 'getAxiomsByClass' || m === 'getOwnAxiomsByClass' ) {
      c.add(this.arr(this.T.map(a0, function(x) { return x.k === 'c' ? self.inst(x.id) : 0; })));
    } else if ( /^(getAxiomByName|getOwnAxiomByName)$/.test(m) ) c.add(this.inst('foam.lang.Property'));
    else if ( m === 'getAxioms' || m === 'getOwnAxioms' ) c.add(this.arr(this.T.join(this.inst('foam.lang.Property'), this.inst('foam.lang.Method'))));
    else if ( m === 'isInstance' || m === 'isSubClass' ) c.add(this.lib('Boolean'));
  },

  // A function of a package: foam.lookup(), a LIB's function.
  callOnSpace: function(r, c) {
    var self = this, m = c.m, full = r.id + '.' + m;
    if ( r.id === 'foam' && m === 'lookup' || m === 'maybeLookup' ) c.add(this.classNamed(c.nodes[0]));
    else if ( full === 'foam.u2.ViewSpec.createView' ) c.add(this.fromSpec(c.args[0] || 0, c.args[1] || 0));
    else if ( this.classes.find(r.id, m) ) {
      c.args.forEach(function(t, i) { self.put('A:' + m + '#' + i, r.id, t); });
      c.later(function() { return self.read('R:' + full); });
    }
  },

  callOnObject: function(r, me_, c, env) {
    var self = this, T = this.T, classes = this.classes, id = r.id, m = c.m, a0 = c.args[0] || 0;
    var isDAO = classes.isA(id, 'foam.dao.DAO'), isElement = classes.isA(id, 'foam.u2.Element');
    if ( ! ( isDAO && this.home(id, m) === 'foam.dao.DAO' && DAO_CALLS.test(m) ) ) {
      c.args.forEach(function(t, i) { if ( t ) self.put('A:' + m + '#' + i, id, t); });
    }
    if ( m === 'SUPER' ) return;
    if ( isDAO && ! isElement && this.callOnDAO(r, c) ) return;
    if ( classes.isA(id, 'foam.lang.Slot') && ! isElement ) {
      if ( m === 'get' ) { c.add(r.el); if ( r.el ) return; }
      if ( m === 'map' ) { this.give(a0, [ r.el ]); c.later(function() { return self.slot(self.result(a0)); }); return; }
      if ( m === 'dot' ) {
        var n = c.nodes[0] && str(c.nodes[0]);
        c.add(this.slot(n ? this.member(r.el, n) : 0, 'foam.lang.internal.SubSlot'));
        return;
      }
    }
    if ( m === 'slot' || m === 'dynamic' ) return this.callSlot(me_, c, env);
    if ( m === 'onDetach' ) { c.add(a0); return; }
    if ( SAME_OBJECT.test(m) && this.home(id, m) === 'foam.lang.FObject' ) {
      c.add(me_);
      if ( m === 'copyFrom' ) this.keysInto(a0, id);
      return;
    }
    if ( m === 'sub' ) {
      var subscription = this.lib('Subscription');
      c.args.forEach(function(t) { self.give(t, [ subscription ]); });
      c.add(subscription);
      return;
    }
    if ( ( isElement || this.home(id, m) === 'foam.lang.Fluent' ) && this.callOnElement(id, me_, c, env) ) return;
    c.later(function() { return self.methodResult(id, me_, c); });
  },

  // What a method the framework says nothing about returns.
  methodResult: function(id, me_, c) {
    var T = this.T, f = this.classes.find(id, c.m);
    var told = this.returnOf(id, c.m);
    var t = T.map(told, function(x, i) { return x.k === 's' ? me_ : T.single(i); });
    if ( ! t && ! told && f && typeof f.m.type === 'string' ) t = this.typed(f.m.type);
    // A property that holds a function.
    if ( f && f.m.k === 'property' ) {
      var held = this.valueOf_(id, f.name);
      this.give(held, c.args, 0);
      t = T.join(t, this.result(held));
    }
    return t;
  },

  callOnDAO: function(r, c) {
    var self = this, T = this.T, m = c.m, a0 = c.args[0] || 0, E = r.el;
    if ( /^(find|put|remove)$/.test(m) ) {
      var put = T.map(a0, function(x, i) { return isObject(x) ? T.single(i) : 0; });
      c.add(this.promise(m === 'put' ? T.join(E, put) : E));
      return true;
    }
    if ( /^(where|orderBy|limit|skip|inX)$/.test(m) ) { c.add(this.dao(E)); return true; }
    if ( m === 'listen' || m === 'pipe' ) {
      // listen(fn) makes a sink of fn, which passes on the name of the event first.
      this.give(a0, [ this.lib('String'), E ]);
      if ( m === 'listen' ) c.add(this.inst('foam.lang.FObject'));
      return true;
    }
    if ( m === 'select' ) {
      this.give(a0, [ E ]);
      var sink = T.map(a0, function(x) { return isObject(x) ? self.inst(x.id, T.join(x.el, E)) : 0; });
      c.later(function() { return self.promise(sink || self.inst('foam.dao.ArraySink', E)); });
      return true;
    }
    return m === 'removeAll' || m === 'cmd';
  },

  // obj.slot(fn) and obj.dynamic(fn): FOAM calls fn with obj as `this`.
  callSlot: function(me_, c, env) {
    var self = this, T = this.T, a0 = c.args[0] || 0, name = c.nodes[0] && str(c.nodes[0]);
    if ( name ) { c.add(this.slot(this.member(me_, name), 'foam.lang.internal.PropertySlot')); return; }
    if ( c.args.length > 1 && c.m === 'slot' ) {
      this.give(a0, c.args.slice(1).map(function(t) {
        return T.map(t, function(x) { return x.k === 'i' ? x.el : 0; });
      }), me_);
    } else this.named(a0, me_);
    this.give(a0, [], c.m === 'dynamic' && env.adding ? this.inst('foam.u2.FunctionNode') : me_);
    c.later(function() { return c.m === 'slot' ? self.slot(self.result(a0)) : self.inst('foam.lang.DynamicFunction'); });
  },

  // The calls that build a view. True when `c` was one.
  callOnElement: function(id, me_, c, env) {
    var self = this, T = this.T, m = c.m;
    var a0 = c.args[0] || 0, a1 = c.args[1] || 0, a2 = c.args[2] || 0;
    if ( m === 'start' || m === 'E' ) {
      var e = this.fromSpec(a0, a1), third = c.nodes[2];
      // start(X, {}, this.view$) stores the element in the property.
      if ( third && third.type === 'MemberExpression' && ! third.computed && third.property.name.endsWith('$') ) {
        T.each(env.seen.get(third.object) || 0, function(o) {
          if ( isObject(o) ) self.put('P:' + third.property.name.slice(0, -1), o.id, e);
        });
      }
      c.add(e);
      return true;
    }
    if ( m === 'end' ) { c.add(this.beforeStart(c.node, env) || this.inst('foam.u2.Element')); return true; }
    if ( m === 'tag' ) this.fromSpec(a0, a1);
    else if ( m === 'add' ) c.args.forEach(function(f) {
      // FOAM reads the names on the data of the context, which a view around may export.
      self.named(f, self.exported(me_) || self.exported(env.self) || me_);
      self.give(f, [], self.inst('foam.u2.FunctionNode'));
    });
    else if ( m === 'select' ) {
      this.give(a1, [ T.map(a0, function(x) { return isObject(x) ? x.el : 0; }) ], this.inst('foam.u2.DAOSelectNode'));
    } else if ( m === 'repeat' ) this.give(a2, [ this.lib('Number') ], me_);
    else if ( m === 'call' || m === 'callIf' || m === 'callIfElse' ) {
      var first = m === 'call' ? 0 : 1, last = m === 'callIfElse' ? 2 : first, at = last + 1;
      var list = c.nodes[at] && c.nodes[at].type === 'ArrayExpression' ? c.nodes[at].elements.map(function(x) { return self.ev(x, env); }) : [];
      for ( var i = first ; i <= last ; i++ ) this.give(c.args[i] || 0, list, me_);
    } else if ( m === 'forEach' ) this.give(a1, [ T.el(a0, 'a'), this.lib('Number') ], me_);
    else if ( m === 'on' ) c.args.forEach(function(f) { self.give(f, [ self.lib('Event') ]); });
    else if ( ! FLUENT.test(m) ) return false;
    // They return the element, unless a view has its own method of that name.
    var home = this.home(id, m), own = home && home !== 'foam.u2.Element' && this.classes.isA(home, 'foam.u2.Element');
    c.later(function() { return own && self.methodResult(id, me_, c) || me_; });
    return true;
  }
};
