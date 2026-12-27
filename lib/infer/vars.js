/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What the variables of a function hold at one place, and the members of them (`o.x`) that
// an assignment or a condition told about. A branch works on a layer over what was known
// before it, so it costs what it changes. undefined: not known here.

function Vars(up) {
  this.up = up || null;
  this.own = new Map();
  // The members (`o.x`) among them.
  this.paths = new Set();
  // What a condition alone narrowed -> what it held before.
  this.said = new Map();
}

Vars.prototype = {
  get: function(k) {
    for ( var v = this ; v ; v = v.up ) if ( v.own.has(k) ) return v.own.get(k);
  },

  has: function(k) { return this.get(k) !== undefined; },

  put: function(k, t) {
    this.own.set(k, t);
    if ( k.indexOf('.') !== -1 ) this.paths.add(k);
  },

  set: function(k, t) {
    this.said.delete(k);
    this.put(k, t);
  },

  // What a condition says: it holds until the branch ends.
  say: function(k, t) {
    if ( ! this.said.has(k) ) this.said.set(k, this.get(k));
    this.put(k, t);
  },

  // Drops what is known of the members of `k`.
  forget: function(k) {
    for ( var v = this ; v ; v = v.up ) v.paths.forEach(function(p) {
      if ( p.startsWith(k + '.') ) this.set(p, undefined);
    }, this);
  },

  layer: function() { return new Vars(this); },

  // All of it, for a function that runs later.
  copy: function() {
    if ( this.up ) return this.up.copy().take(this, this.up);
    var v = new Vars();
    v.own = new Map(this.own);
    v.paths = new Set(this.paths);
    return v;
  },

  // Says all that `v` says since `base`, conditions included.
  take: function(v, base) {
    if ( v.up && v.up !== base ) this.take(v.up, base);
    v.own.forEach(function(t, k) {
      if ( ! v.said.has(k) ) this.said.delete(k);
      else if ( ! this.said.has(k) || this.get(k) !== v.said.get(k) ) this.said.set(k, v.said.get(k));
      this.put(k, t);
    }, this);
    return this;
  },

  // Goes on after its branches, layers of it or of what it is a layer of. What a condition
  // said holds on only after a branch that is the only one. True when a value changed.
  after: function(branches, join) {
    if ( branches.length < 2 ) {
      if ( branches[0] ) this.take(branches[0], branches[0].up);
      return false;
    }
    var changed = false;
    new Set(branches.flatMap(function(v) { return Array.from(v.own.keys()); })).forEach(function(k) {
      var all = branches.map(function(v) { return v.said.has(k) ? v.said.get(k) : v.get(k); });
      var known = all.filter(function(t) { return t !== undefined; });
      // What is known of obj.name holds only where every branch knows it.
      var t = known.length === all.length || known.length && k.indexOf('.') === -1 ? known.reduce(join) : undefined;
      var old = this.get(k);
      if ( t === old ) return;
      changed = changed || old !== undefined;
      this.set(k, t);
    }, this);
    return changed;
  }
};

module.exports = Vars;
