/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What an expression is, and what it tells: the assignments, the arguments, the
// conditions that narrow a value. Methods of the Evaluator (./file.js).

var isObject = require('./types').isObject;
var str = require('../read/declarations').str;

var GLOBALS = /^(document|window|console|Math|JSON|Object|Array|Promise|Date|localStorage|navigator|Number|String|URL|Set|Map|Symbol|event)$/;

function pathOf(n) {
  if ( n.type === 'ThisExpression' ) return 'this';
  if ( n.type === 'Identifier' ) return n.name;
  if ( n.type !== 'MemberExpression' || n.computed ) return null;
  var p = pathOf(n.object);
  return p && p + '.' + n.property.name;
}

function keyName(p) {
  return p.computed ? null : p.key.type === 'Identifier' ? p.key.name : String(p.key.value);
}

module.exports = {
  ev: function(n, env) {
    if ( ! n ) return 0;
    var t = this.ev_(n, env);
    env.seen.set(n, t);
    return t;
  },

  ev_: function(n, env) {
    var self = this, T = this.T;
    switch ( n.type ) {
      case 'ThisExpression': return env.self;
      case 'Literal':
        return n.regex ? this.lib('RegExp') : typeof n.value === 'string' ? this.lib('String') :
          typeof n.value === 'number' ? this.lib('Number') : typeof n.value === 'boolean' ? this.lib('Boolean') : 0;
      case 'TemplateLiteral':
        n.expressions.forEach(function(e) { self.ev(e, env); });
        return this.lib('String');
      case 'Identifier': {
        var t = this.lookup(env, n.name);
        if ( t !== undefined ) return t;
        if ( GLOBALS.test(n.name) ) return this.lib(n.name + '.');
        if ( n.name === 'ctrl' ) return this.fromContext('ctrl');
        return this.classes.isNamespace(n.name) ? T.of('n', n.name) : 0;
      }
      case 'ChainExpression': return this.ev(n.expression, env);
      case 'AwaitExpression': return this.unpromise(this.ev(n.argument, env));
      case 'UpdateExpression': this.ev(n.argument, env); return this.lib('Number');
      case 'UnaryExpression': {
        this.ev(n.argument, env);
        var o = n.operator;
        return o === '!' ? this.lib('Boolean') : o === 'typeof' ? this.lib('String') : o === 'void' || o === 'delete' ? 0 : this.lib('Number');
      }
      case 'SpreadElement': return T.el(this.ev(n.argument, env), 'a');
      case 'SequenceExpression': return n.expressions.map(function(e) { return self.ev(e, env); }).pop() || 0;
      case 'ConditionalExpression': return this.conditional(n, env);
      case 'AssignmentExpression': return this.assignment(n, env);
      case 'LogicalExpression': return this.logical(n, env);
      case 'BinaryExpression': {
        var l = this.ev(n.left, env), r = this.ev(n.right, env), op = n.operator;
        if ( op === '+' ) return this.sum(l, r);
        return /^([<>=!]=?=?|instanceof|in)$/.test(op) ? this.lib('Boolean') : this.lib('Number');
      }
      case 'MemberExpression': return n.computed ? this.element(n, env) : this.property(n, env);
      case 'ArrayExpression': return this.arr(n.elements.reduce(function(t, e) { return T.join(t, self.ev(e, env)); }, 0));
      case 'ObjectExpression': return this.literal(n, env);
      case 'FunctionExpression': case 'ArrowFunctionExpression': return this.func(n, env);
      case 'NewExpression': return this.construct(n, env);
      case 'CallExpression': return this.callExpression(n, env);
      case 'TaggedTemplateExpression': this.ev(n.tag, env); this.ev(n.quasi, env); return 0;
      case 'YieldExpression': this.ev(n.argument, env); return 0;
    }
    return 0;
  },

  conditional: function(n, env) {
    this.ev(n.test, env);
    var base = env.v, r = 0;
    this.join(env, base, [ true, false ].map(function(yes) {
      return this.branch(env, base, function() {
        this.narrow(n.test, yes, env);
        r = this.T.join(r, this.ev(yes ? n.consequent : n.alternate, env));
      });
    }, this));
    return r;
  },

  logical: function(n, env) {
    var l = this.ev(n.left, env), base = env.v, r;
    this.join(env, base, [ base.layer(), this.branch(env, base, function() {
      if ( n.operator !== '??' ) this.narrow(n.left, n.operator === '&&', env);
      r = this.ev(n.right, env);
    }) ]);
    return n.operator === '&&' ? r : this.T.join(l, r);
  },

  assignment: function(n, env) {
    var o = n.operator, l = o === '=' ? 0 : this.ev(n.left, env), r = this.ev(n.right, env);
    if ( o === '+=' ) r = this.sum(l, r);
    else if ( /^(\|\||&&|\?\?)=$/.test(o) ) r = this.T.join(l, r);
    else if ( o !== '=' ) r = this.lib('Number');
    this.store(n.left, r, env);
    return r;
  },

  sum: function(l, r) {
    var S = this.lib('String');
    return l === S || r === S ? S : this.lib('Number');
  },

  // obj.name
  property: function(n, env) {
    var t = this.ev(n.object, env), name = n.property.name, found = [];
    var r = this.member(t, name, found);
    if ( t >= 2 ) this.answer(n.property.end, found);
    else this.unknown(n, env);
    var p = pathOf(n);
    return p && env.v.has(p) ? env.v.get(p) : r;
  },

  // obj[key]
  element: function(n, env) {
    var self = this, T = this.T, t = this.ev(n.object, env), key = n.property;
    var s = str(key);
    this.ev(key, env);
    if ( key.type === 'BinaryExpression' && str(key.right) === '$' ) {
      return T.map(t, function(a) { return isObject(a) ? self.inst('foam.lang.internal.PropertySlot') : 0; });
    }
    if ( s ) return this.member(t, s);
    return T.map(t, function(a) {
      return a.k === 'a' ? a.el : a.k === 'o' ? self.read('O:' + a.id + '.*') : a.k === 'x' ? self.dao(0) : 0;
    });
  },

  construct: function(n, env) {
    var self = this, c = n.callee.type === 'Identifier' && n.callee.name;
    var args = n.arguments.map(function(x) { return self.ev(x, env); });
    if ( c === 'Promise' ) {
      var name = this.nameOf(n);
      this.T.each(args[0] || 0, function(f) { if ( f.k === 'f' ) self.write('AF:' + f.id + '#0', self.T.of('r', name)); });
      this.drain(env);
      return this.promise(this.read('Q:' + name));
    }
    if ( c ) return this.lib(c);
    this.ev(n.callee, env);
    return 0;
  },

  // A function value. Its body runs when the call it is handed to has said what it gets.
  func: function(fn, env) {
    var name = this.nameOf(fn);
    this.unit.functions.set(name, fn);
    env.wait.push([ fn, name, this.closure(env) ]);
    return this.T.of('f', name);
  },

  drain: function(env) {
    while ( env.wait.length ) {
      var waiting = env.wait;
      env.wait = [];
      for ( var i = 0 ; i < waiting.length ; i++ ) {
        var fn = waiting[i][0], name = waiting[i][1], up = waiting[i][2];
        this.body(fn, name, up, fn.type === 'ArrowFunctionExpression' ? up.self : this.read('TF:' + name), []);
      }
    }
  },

  callExpression: function(n, env) {
    var self = this, T = this.T, c = n.callee, held = env.wait;
    env.wait = [];
    var call = { node: n, nodes: n.arguments, ft: 0, rt: 0, m: null };
    if ( c.type === 'MemberExpression' && ! c.computed ) {
      var model = c.object.type === 'Identifier' && c.object.name === 'foam' && /^[A-Z]+$/.test(c.property.name) && n.arguments[0];
      if ( model && model.type === 'ObjectExpression' ) {
        env.wait = held;
        this.declaration(c.property.name, model, env);
        return 0;
      }
      call.ft = this.ev(c, env);
      call.rt = env.seen.get(c.object) || 0;
      call.m = c.property.name;
      // Only a class has these: what holds one, such as a property `of`, may be known as some object.
      if ( /^get(Own)?Axiom(ByName|sByClass|s)$/.test(call.m) ) {
        call.rt = T.map(call.rt, function(a, i) { return isObject(a) ? 0 : T.single(i); });
        if ( call.rt < 2 ) call.rt = T.of('c', 'foam.lang.FObject');
      }
    } else call.ft = this.ev(c, env);

    var adding = env.adding;
    env.adding = call.m === 'add';
    call.args = n.arguments.map(function(x) { return self.ev(x, env); });
    env.adding = adding;

    var statics = c.type === 'MemberExpression' && c.object.type === 'Identifier' && /^(Object|Array|Promise|JSON)$/.test(c.object.name);
    var r = statics ? this.callStatic(c.object.name + '.' + call.m, call.args) :
      call.m === 'SUPER' && env.m ? this.callSuper(call.args, env) : this.call(call, env);
    this.drain(env);
    env.wait = held;
    return r;
  },

  callStatic: function(name, args) {
    var self = this, T = this.T, a0 = args[0] || 0;
    if ( name === 'Promise.all' || name === 'Promise.allSettled' ) {
      return this.promise(this.arr(T.map(T.el(a0, 'a'), function(a, i) { return a.k === 'p' ? a.el : T.single(i); })));
    }
    if ( name === 'Promise.resolve' ) return this.promise(a0);
    if ( name === 'Object.keys' ) return this.arr(this.lib('String'));
    if ( name === 'Object.values' ) return this.arr(T.map(a0, function(a) { return a.k === 'o' ? self.valuesOf(a.id) : 0; }));
    if ( name === 'Object.assign' || name === 'Object.create' ) return a0;
    return name === 'Array.from' ? this.arr(T.el(a0, 'a')) : 0;
  },

  callSuper: function(args, env) {
    var self = this, T = this.T, up = this.classes.superOf(env.cls);
    if ( ! up ) return 0;
    args.forEach(function(t, i) { self.put('A:' + env.m + '#' + i, up, t); });
    this.drain(env);
    return T.map(this.returnOf(up, env.m), function(x, i) { return x.k === 's' ? env.self : T.single(i); });
  },

  valuesOf: function(name) {
    var self = this;
    return this.facts.keysOf(name).reduce(function(t, k) { return self.T.join(t, self.read('O:' + name + '.' + k)); },
      this.read('O:' + name + '.*'));
  },

  // What is written into `left`.
  store: function(left, t, env) {
    var self = this, T = this.T;
    if ( left.type !== 'MemberExpression' ) return this.bind(left, t, env, true);
    this.ev(left, env);
    var n = left.computed ? str(left.property) : left.property.name;
    var p = ! left.computed && pathOf(left);
    if ( p ) {
      env.v.set(p, t || undefined);
      env.v.forget(p);
    }
    T.each(env.seen.get(left.object) || 0, function(a) {
      if ( isObject(a) && n ) {
        if ( n.endsWith('$') ) self.put('P:' + n.slice(0, -1), a.id, T.map(t, function(x) { return x.k === 'i' ? x.el : 0; }));
        else self.put('P:' + n, a.id, t);
      } else if ( a.k === 'o' ) self.write('O:' + a.id + '.' + ( n || '*' ), t);
      else if ( a.k === 'c' && n && ! self.classes.find(a.id, n) ) self.write('K:' + a.id + '.' + n, t);
    });
  },

  // list.push(x): the variable or property `target` holds an array of x too.
  pushTo: function(target, t, env) {
    if ( target.type !== 'Identifier' ) return this.store(target, t, env);
    var old = this.lookup(env, target.name);
    if ( old !== undefined ) this.assign(env, target.name, this.T.join(old, t));
  },

  literal: function(o, env) {
    var self = this, T = this.T, name = this.nameOf(o), keys = [], cls = null;
    o.properties.forEach(function(p) {
      if ( p.type !== 'Property' ) { self.ev(p.argument, env); return; }
      var k = keyName(p), t = self.ev(p.value, env);
      if ( k === 'class' ) cls = str(p.value);
      if ( k ) {
        keys.push(k);
        self.write('O:' + name + '.' + k, t);
      } else {
        self.ev(p.key, env);
        self.write('O:' + name + '.*', t);
      }
    });
    this.facts.shape(name, keys);
    var id = this.classes.full(cls);
    if ( ! id ) return T.of('o', name);
    this.keysInto(T.of('o', name), id);
    return T.of('v', id);
  },

  // `t` as an instance of `c`, where a condition says it is one.
  refine: function(t, c) {
    var self = this, T = this.T, classes = this.classes, r = 0;
    T.each(t, function(a, i) {
      if ( ! isObject(a) ) return;
      if ( classes.isA(a.id, c) ) r = T.join(r, T.single(i));
      else if ( classes.isA(c, a.id) ) r = T.join(r, self.inst(c, a.el));
    });
    return r || this.inst(c, T.el(t));
  },

  narrow: function(n, yes, env) {
    if ( n.type === 'UnaryExpression' && n.operator === '!' ) return this.narrow(n.argument, ! yes, env);
    if ( n.type === 'LogicalExpression' ) {
      if ( n.operator === ( yes ? '&&' : '||' ) ) {
        this.narrow(n.left, yes, env);
        this.narrow(n.right, yes, env);
      }
      return;
    }
    if ( n.type === 'BinaryExpression' ) return this.narrowComparison(n, yes, env);
    if ( n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.arguments[0] ) this.narrowTest(n, yes, env);
  },

  narrowComparison: function(n, yes, env) {
    var self = this, T = this.T, o = n.operator;
    var eq = o === '==' || o === '===', ne = o === '!=' || o === '!==';
    if ( ( eq && yes || ne && ! yes ) && n.left.type === 'MemberExpression' && n.left.property.name === 'cls_' ) {
      T.each(env.seen.get(n.right) || 0, function(a) {
        if ( a.k === 'c' ) self.setPath(n.left.object, function() { return self.inst(a.id); }, env);
      });
    }
    if ( n.left.type === 'UnaryExpression' && n.left.operator === 'typeof' && ( eq || ne ) ) {
      var s = str(n.right), same = eq === yes;
      var lib = /^(string|number|boolean)$/.test(s) && s[0].toUpperCase() + s.slice(1);
      if ( s === 'function' ) this.setPath(n.left.argument, function(t) {
        return T.keep(t, function(a) { return /^[fmc]$/.test(a.k) === same; });
      }, env);
      else if ( lib ) this.setPath(n.left.argument, function(t) {
        return T.keep(t, function(a) { return ( a.k === 'l' && a.id === lib ) === same; });
      }, env);
    }
    if ( o === 'instanceof' && n.right.type === 'Identifier' && n.right.name === 'Array' ) {
      this.setPath(n.left, function(t) { return T.keep(t, function(a) { return ( a.k === 'a' ) === yes; }); }, env);
    }
  },

  // Array.isArray(x), foam.String.isInstance(x), Cls.isInstance(x)
  narrowTest: function(n, yes, env) {
    var self = this, T = this.T, m = n.callee.property.name, value = n.arguments[0], on = n.callee.object;
    var only = function(test) {
      self.setPath(value, function(t) { return T.keep(t, function(a) { return test(a) === yes; }); }, env);
    };
    if ( m === 'isArray' || m === 'isInstance' && pathOf(on) === 'foam.Array' ) return only(function(a) { return a.k === 'a'; });
    if ( m !== 'isInstance' ) return;
    var plain = /^foam\.(String|Function|Object)$/.exec(pathOf(on) || '');
    if ( plain ) {
      return only({ String: function(a) { return a.k === 'l' && a.id === 'String'; },
        Function: function(a) { return a.k === 'f' || a.k === 'm'; },
        Object: function(a) { return a.k === 'o'; } }[plain[1]]);
    }
    T.each(env.seen.get(on) || 0, function(c) {
      if ( c.k !== 'c' ) return;
      self.setPath(value, function(t) {
        return yes ? self.refine(t, c.id) : T.keep(t, function(x) { return ! ( isObject(x) && self.classes.isA(x.id, c.id) ); });
      }, env);
    });
  },

  setPath: function(n, f, env) {
    var p = pathOf(n);
    if ( ! p || p === 'this' ) return;
    var isName = n.type === 'Identifier';
    var old = isName ? this.lookup(env, p) : env.v.has(p) ? env.v.get(p) : env.seen.get(n);
    if ( isName && old === undefined ) return;
    // A variable of a function around is not this one's: only what the condition says is.
    env.v.say(isName && ! env.v.has(p) ? p + '.' : p, f(old || 0));
  },

  keyName: keyName,
  pathOf: pathOf
};
