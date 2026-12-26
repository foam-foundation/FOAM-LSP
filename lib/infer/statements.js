/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Statements and variables: what a variable holds at each place, and a function's body.
// Methods of the Evaluator (./file.js).

module.exports = {
  // The scope a function written here sees.
  closure: function(env) {
    return { v: new Map(env.v), up: env.up, id: env.id, re: env.re, self: env.self, selfName: env.selfName, cls: env.cls, m: env.m };
  },

  scope: function(props) {
    return Object.assign({ v: new Map(), up: null, id: '', re: new Set(), self: 0, selfName: '', cls: null, m: null,
      ret: 0, seen: this.unit.seen, wait: [], names: 0 }, props);
  },

  // What the variable holds here, or undefined when no function around declares it.
  lookup: function(env, name) {
    for ( var e = env ; e ; e = e.up ) {
      if ( ! e.v.has(name) ) continue;
      var t = e.v.get(name);
      // A closure may run after any assignment.
      return e === env || ! e.re.has(name) ? t : this.T.join(t, this.read('V:' + e.id + '.' + name));
    }
  },

  assign: function(env, name, t) {
    for ( var e = env ; e ; e = e.up ) {
      if ( ! e.v.has(name) ) continue;
      if ( e === env ) {
        e.v.set(name, t);
        if ( e.v.size > e.names ) Array.from(e.v.keys()).forEach(function(k) { if ( k.startsWith(name + '.') ) e.v.delete(k); });
      }
      if ( e.re.has(name) ) this.write('V:' + e.id + '.' + name, t);
      return;
    }
  },

  // A declared name or pattern takes `t`.
  bind: function(p, t, env) {
    var self = this, T = this.T;
    if ( ! p ) return;
    if ( p.type === 'Identifier' ) {
      env.v.set(p.name, t);
      if ( env.re.has(p.name) ) this.write('V:' + env.id + '.' + p.name, t);
    } else if ( p.type === 'AssignmentPattern' ) this.bind(p.left, T.join(t, this.ev(p.right, env)), env);
    else if ( p.type === 'RestElement' ) this.bind(p.argument, t, env);
    else if ( p.type === 'ArrayPattern' ) p.elements.forEach(function(e) { if ( e ) self.bind(e, T.el(t, 'a'), env); });
    else if ( p.type === 'ObjectPattern' ) p.properties.forEach(function(q) {
      if ( q.type !== 'Property' ) return self.bind(q.argument, 0, env);
      var k = self.keyName(q);
      self.bind(q.value, k ? self.member(t, k) : 0, env);
    });
  },

  declare: function(statement, env, each) {
    var self = this;
    statement.declarations.forEach(function(d) {
      var v = each !== undefined ? each : d.init ? self.ev(d.init, env) : 0;
      if ( d.init ) self.drain(env);
      if ( d.init || each !== undefined || d.id.type !== 'Identifier' || ! env.v.has(d.id.name) ) self.bind(d.id, v, env);
    });
  },

  merge: function(a, b) {
    var self = this, r = new Map(a);
    b.forEach(function(t, k) {
      if ( a.has(k) ) r.set(k, self.T.join(a.get(k), t));
      // What a condition said about obj.name holds only where both branches say it.
      else if ( k.indexOf('.') === -1 ) r.set(k, t);
    });
    a.forEach(function(t, k) { if ( k.indexOf('.') > 0 && ! b.has(k) ) r.delete(k); });
    return r;
  },

  // Runs `body` as a loop does: a second time when the first changed a variable.
  loop: function(env, body) {
    var before = env.v;
    env.v = new Map(before);
    body();
    var after = this.merge(before, env.v);
    var changed = Array.from(before.keys()).some(function(k) { return after.get(k) !== before.get(k); });
    env.v = after;
    if ( ! changed || env.deep >= 2 ) return;
    env.deep = ( env.deep || 0 ) + 1;
    body();
    env.v = this.merge(after, env.v);
    env.deep--;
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
      case 'Program': case 'BlockStatement': return this.runList(n.body, env);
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
      case 'BreakStatement': case 'ContinueStatement': return true;
      case 'IfStatement': return this.runIf(n, env);
      case 'ForStatement':
        if ( n.init ) n.init.type === 'VariableDeclaration' ? this.declare(n.init, env) : this.ev(n.init, env);
        this.loop(env, function() {
          if ( n.test ) { self.ev(n.test, env); self.narrow(n.test, true, env); }
          self.run(n.body, env);
          if ( n.update ) self.ev(n.update, env);
        });
        return false;
      case 'ForOfStatement': case 'ForInStatement': {
        var list = this.ev(n.right, env);
        var one = n.type === 'ForOfStatement' ? T.el(list, 'a') : this.lib('String');
        this.loop(env, function() {
          if ( n.left.type === 'VariableDeclaration' ) self.declare(n.left, env, one);
          else self.store(n.left, one, env);
          self.run(n.body, env);
        });
        return false;
      }
      case 'WhileStatement': case 'DoWhileStatement':
        this.loop(env, function() {
          self.ev(n.test, env);
          if ( n.type === 'WhileStatement' ) self.narrow(n.test, true, env);
          self.run(n.body, env);
        });
        return false;
      case 'TryStatement': return this.runTry(n, env);
      case 'SwitchStatement': return this.runSwitch(n, env);
      case 'LabeledStatement': return this.run(n.body, env);
    }
    return false;
  },

  runIf: function(n, env) {
    this.ev(n.test, env);
    var before = env.v;
    env.v = new Map(before);
    this.narrow(n.test, true, env);
    var end1 = this.run(n.consequent, env), a = env.v;
    env.v = new Map(before);
    this.narrow(n.test, false, env);
    var end2 = n.alternate ? this.run(n.alternate, env) : false, b = env.v;
    env.v = end1 && ! end2 ? b : end2 && ! end1 ? a : this.merge(a, b);
    return end1 && end2;
  },

  runTry: function(n, env) {
    var before = new Map(env.v);
    this.run(n.block, env);
    env.v = this.merge(env.v, before);
    if ( n.handler ) {
      this.bind(n.handler.param, this.lib('Error'), env);
      this.run(n.handler.body, env);
      env.v = this.merge(env.v, before);
    }
    if ( n.finalizer ) this.run(n.finalizer, env);
    return false;
  },

  runSwitch: function(n, env) {
    var self = this;
    this.ev(n.discriminant, env);
    var before = env.v, after = before;
    n.cases.forEach(function(c) {
      env.v = new Map(before);
      if ( c.test ) self.ev(c.test, env);
      c.consequent.forEach(function(s) { self.run(s, env); });
      after = self.merge(after, env.v);
    });
    env.v = after;
    return false;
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
    env.names = fn.params.length;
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
