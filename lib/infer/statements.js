/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Statements and variables: what a variable holds at each place, and a function's body.
// Methods of the Evaluator (./file.js).

var Vars = require('./vars');

// The names a pattern assigns or declares.
function namesOf(p) {
  if ( ! p ) return [];
  switch ( p.type ) {
    case 'Identifier':        return [ p.name ];
    case 'AssignmentPattern': return namesOf(p.left);
    case 'RestElement':       return namesOf(p.argument);
    case 'ArrayPattern':      return p.elements.flatMap(namesOf);
    case 'ObjectPattern':     return p.properties.flatMap(function(q) { return namesOf(q.value || q); });
  }
  return [];
}

module.exports = {
  namesOf: namesOf,

  // The scope a function written here sees.
  closure: function(env) {
    return { v: env.v.copy(), up: env.up, id: env.id, re: env.re, self: env.self, selfName: env.selfName, cls: env.cls, m: env.m };
  },

  scope: function(props) {
    return Object.assign({ v: new Vars(), up: null, id: '', re: { all: new Set(), inner: new Set() }, self: 0, selfName: '', cls: null, m: null,
      ret: 0, seen: this.unit.seen, wait: [], jumps: null }, props);
  },

  // What the variable holds here, or undefined when no function around declares it.
  lookup: function(env, name) {
    var said = env.v.get(name + '.');
    if ( said !== undefined ) return said;
    for ( var e = env ; e ; e = e.up ) {
      var t = e.v.get(name);
      if ( said === undefined ) said = e.v.get(name + '.');
      if ( t === undefined ) continue;
      if ( said !== undefined ) t = said;
      // A closure may run after any assignment, and what it assigns may be here already.
      return ! ( e === env ? e.re.inner : e.re.all ).has(name) ? t : this.T.join(t, this.read('V:' + e.id + '.' + name));
    }
  },

  assign: function(env, name, t) {
    env.v.forget(name);
    for ( var e = env ; e ; e = e.up ) {
      if ( ! e.v.has(name) ) continue;
      if ( e === env ) e.v.set(name, t);
      if ( e.re.all.has(name) ) this.write('V:' + e.id + '.' + name, t);
      return;
    }
  },

  // A name or a pattern takes `t`: a declared one, or `again` one there already.
  bind: function(p, t, env, again) {
    var self = this, T = this.T;
    if ( ! p ) return;
    if ( p.type === 'Identifier' ) {
      if ( again ) return this.assign(env, p.name, t);
      env.v.set(p.name, t);
      env.v.forget(p.name);
      if ( env.re.all.has(p.name) ) this.write('V:' + env.id + '.' + p.name, t);
    } else if ( p.type === 'AssignmentPattern' ) this.bind(p.left, T.join(t, this.ev(p.right, env)), env, again);
    else if ( p.type === 'RestElement' ) this.bind(p.argument, t, env, again);
    else if ( p.type === 'ArrayPattern' ) p.elements.forEach(function(e) {
      self.bind(e, e && e.type === 'RestElement' ? t : T.el(t, 'a'), env, again);
    });
    else if ( p.type === 'ObjectPattern' ) p.properties.forEach(function(q) {
      if ( q.type !== 'Property' ) return self.bind(q.argument, 0, env, again);
      var k = self.keyName(q);
      self.bind(q.value, k ? self.member(t, k) : 0, env, again);
    });
    else if ( again && p.type === 'MemberExpression' ) this.store(p, t, env);
  },

  declare: function(statement, env, each) {
    var self = this;
    statement.declarations.forEach(function(d) {
      var v = each !== undefined ? each : d.init ? self.ev(d.init, env) : 0;
      if ( d.init ) self.drain(env);
      if ( d.init || each !== undefined || d.id.type !== 'Identifier' || ! env.v.has(d.id.name) ) self.bind(d.id, v, env);
    });
  },

  // Runs `f` on a layer over `base`: the layer, or null when `f` does not reach its end.
  branch: function(env, base, f) {
    var v = env.v = base.layer();
    return f.call(this) === true ? null : v;
  },

  // Goes on after the branches of `base`. True when none reached its end.
  join: function(env, base, branches) {
    branches = branches.filter(Boolean);
    env.v = base;
    base.after(branches, this.T.join);
    return ! branches.length;
  },

  // Runs `f`, which `break` leaves, and `continue` too when it is a loop: { out, next }, the
  // layers at the one and at the other.
  jumps: function(env, isLoop, base, f) {
    var jumps = env.jumps = { up: env.jumps, isLoop: isLoop, base: base, out: [], next: [] };
    f();
    env.jumps = jumps.up;
    return jumps;
  },

  // Runs `body`, then `update`, as a loop does: again while a variable changes, a few times
  // at most.
  loop: function(env, body, update) {
    var self = this, base = env.v, deep = env.deep || 0;
    var changes = function() {
      var end, jumps = self.jumps(env, true, base, function() { end = self.branch(env, base, body); });
      var ways = jumps.next.concat(end || []);
      if ( update && ways.length ) {
        env.v = base.layer();
        env.v.after(ways, self.T.join);
        self.ev(update, env);
        ways = [ env.v ];
      }
      env.v = base;
      return base.after(jumps.out.concat(ways, base.layer()), self.T.join);
    };
    for ( var more = deep > 1 ? 0 : deep ? 1 : 3 ; changes() && more ; more-- ) env.deep = deep + 1;
    env.deep = deep;
  },

  // Runs a statement; true when the code after it cannot be reached.
  run: function(n, env) {
    var done = this.run_(n, env);
    if ( env.wait.length ) this.drain(env);
    return done;
  },

  runList: function(list, env) {
    var self = this, end = false;
    list.forEach(function(s) {
      if ( s.type === 'FunctionDeclaration' && s.id ) env.v.set(s.id.name, self.T.of('f', self.nameOf(s)));
    });
    list.forEach(function(s) { if ( self.run(s, env) ) end = true; });
    return end;
  },

  run_: function(n, env) {
    var self = this, T = this.T;
    if ( ! n ) return false;
    switch ( n.type ) {
      case 'Program': return this.runList(n.body, env);
      case 'BlockStatement': return this.runScope(n.body, env, function() { return self.runList(n.body, env); });
      case 'VariableDeclaration': this.declare(n, env); return false;
      case 'ExpressionStatement': this.ev(n.expression, env); return false;
      case 'FunctionDeclaration': {
        var name = this.nameOf(n);
        this.unit.functions.set(name, n);
        if ( n.id ) env.v.set(n.id.name, T.of('f', name));
        env.wait.push([ n, name, this.closure(env) ]);
        return false;
      }
      case 'ReturnStatement':
        env.ret = T.join(env.ret, n.argument ? this.ev(n.argument, env) : 0);
        return true;
      case 'ThrowStatement': this.ev(n.argument, env); return true;
      case 'BreakStatement': case 'ContinueStatement': {
        var to = env.jumps;
        while ( to && ! to.isLoop && n.type === 'ContinueStatement' ) to = to.up;
        if ( to ) to[n.type === 'BreakStatement' ? 'out' : 'next'].push(to.base.layer().take(env.v, to.base));
        return true;
      }
      case 'IfStatement': return this.runIf(n, env);
      case 'ForStatement':
        return this.runScope([ n.init ], env, function() {
          if ( n.init ) n.init.type === 'VariableDeclaration' ? self.declare(n.init, env) : self.ev(n.init, env);
          self.loop(env, function() {
            if ( n.test ) { self.ev(n.test, env); self.narrow(n.test, true, env); }
            return self.run(n.body, env);
          }, n.update);
        });
      case 'ForOfStatement': case 'ForInStatement': {
        var list = this.ev(n.right, env);
        var one = n.type === 'ForOfStatement' ? T.el(list, 'a') : this.lib('String');
        return this.runScope([ n.left ], env, function() {
          self.loop(env, function() {
            if ( n.left.type === 'VariableDeclaration' ) self.declare(n.left, env, one);
            else self.store(n.left, one, env);
            return self.run(n.body, env);
          });
        });
      }
      case 'WhileStatement': case 'DoWhileStatement':
        this.loop(env, function() {
          self.ev(n.test, env);
          if ( n.type === 'WhileStatement' ) self.narrow(n.test, true, env);
          return self.run(n.body, env);
        });
        return false;
      case 'TryStatement': return this.runTry(n, env);
      case 'SwitchStatement': return this.runSwitch(n, env);
      case 'LabeledStatement': return this.run(n.body, env);
    }
    return false;
  },

  // Runs `f`, after which the names `list` declares with let or const mean what they did.
  runScope: function(list, env, f) {
    var names = list.flatMap(function(n) {
      return n && n.type === 'VariableDeclaration' && n.kind !== 'var' ? n.declarations.flatMap(function(d) { return namesOf(d.id); }) : [];
    });
    var held = names.map(function(k) { return env.v.get(k); });
    var end = f() === true;
    names.forEach(function(k, i) { env.v.set(k, held[i]); });
    return end;
  },

  runIf: function(n, env) {
    this.ev(n.test, env);
    var base = env.v;
    return this.join(env, base, [ true, false ].map(function(yes) {
      return this.branch(env, base, function() {
        this.narrow(n.test, yes, env);
        return this.run(yes ? n.consequent : n.alternate, env);
      });
    }, this));
  },

  runTry: function(n, env) {
    var self = this, base = env.v, h = n.handler, tried;
    var ways = [ this.branch(env, base, function() { tried = env.v; return self.run(n.block, env); }) ];
    if ( h ) ways.push(this.branch(env, base, function() {
      // The error may come before what the block assigned, or after it.
      env.v.after([ base.layer(), tried ], self.T.join);
      self.bind(h.param, self.lib('Error'), env);
      return self.run(h.body, env);
    }));
    var end = this.join(env, base, ways);
    return n.finalizer && this.run(n.finalizer, env) || end;
  },

  runSwitch: function(n, env) {
    var self = this, base = env.v, above = null, whole = false;
    this.ev(n.discriminant, env);
    var out = this.jumps(env, false, base, function() {
      n.cases.forEach(function(c) {
        whole = whole || ! c.test;
        above = self.branch(env, base, function() {
          // The case above goes on into this one.
          if ( above ) env.v.after([ base.layer(), above ], self.T.join);
          if ( c.test ) self.ev(c.test, env);
          return self.runList(c.consequent, env);
        });
      });
    }).out;
    return this.join(env, base, out.concat(above || [], whole ? [] : base.layer()));
  },

  // The body of a function: `given` what its place says the parameters are.
  body: function(fn, name, up, self, given, meta) {
    var me = this, T = this.T;
    var env = this.scope({ up: up, id: name, re: this.reassigned(fn), self: self,
      selfName: fn.type === 'ArrowFunctionExpression' ? up.selfName : name,
      cls: meta && meta.cls || up.cls, m: meta && meta.m || up.m });
    fn.params.forEach(function(p, i) {
      var t = T.join(given[i] || 0, me.read('AF:' + name + '#' + i));
      me.bind(p, p.type === 'RestElement' ? me.arr(t) : t, env);
    });
    if ( fn.body.type === 'BlockStatement' ) this.run(fn.body, env);
    else {
      env.ret = this.ev(fn.body, env);
      this.drain(env);
    }
    var r = fn.async ? this.promise(env.ret) : env.ret;
    if ( r === 1 ) r = 0;
    this.write('RF:' + name, r);
    return r;
  }
};
