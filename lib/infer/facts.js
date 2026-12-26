/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What the project says about its values, and who asked: a fact is a type under a key,
// written by one file or several; a reader of a key is evaluated again when it changes.
//   V:scope.name a variable a closure assigns     AF:fn#i, TF:fn, RF:fn a function's argument, `this`, result
//   R:class.method a method's result              A:name#i, P:name, RS:name facts told by member name, per class
//   X:data what a class exports as `data`
//   O:literal.key a key of an object literal      K:class.NAME a constant     E:name a context key     Q:n a resolve

// `saved` is what dump() gave.
function facts(types, saved) {
  var values = new Map();    // key -> { t, by: Map(unit -> t) }
  var classes = new Map();   // 'P:name' -> Set of the class ids it is told about
  var readers = new Map();   // key -> Set of units
  var shapes = new Map();    // literal name -> { keys, unit }
  var dirty = new Set();
  var wrote = new Map();     // unit -> Set of the keys it writes
  var now = null;            // while a file is evaluated: key -> { t: what it says now, was: what all said }
  var store = { unit: null, values: values, classes: classes, readers: readers, shapes: shapes, dirty: dirty };

  function touched(key) {
    var r = readers.get(key);
    if ( r ) r.forEach(function(u) { dirty.add(u); });
  }

  store.note = function(key) {
    var r = readers.get(key);
    if ( ! r ) readers.set(key, r = new Set());
    r.add(store.unit);
  };

  store.read = function(key) {
    store.note(key);
    var v = values.get(key);
    return v ? v.t : 0;
  };

  store.write = function(key, t, unit) {
    if ( ! t ) return;
    unit = unit || store.unit;
    var v = values.get(key);
    if ( ! v ) values.set(key, v = { t: 0, by: new Map() });
    var was = v.t;
    v.t = types.join(v.t, t);
    if ( now ) {
      var said = now.get(key);
      if ( ! said ) now.set(key, said = { t: 0, was: was });
      said.t = types.join(said.t, t);
      return;
    }
    v.by.set(unit, types.join(v.by.get(unit) || 0, t));
    if ( v.t !== was ) changed(key);
  };

  function changed(key) {
    touched(key);
    // A fact told about one class is read by member name.
    var at = key.indexOf('@');
    if ( at !== -1 ) touched(key.slice(0, at));
  }

  // Runs `f`, which evaluates the file `unit`. What it says takes the place of what the file
  // said before, when it knew less of the others; with `keep` it is added.
  store.evaluate = function(unit, keep, f) {
    store.unit = unit;
    now = new Map();
    try { return f(); }
    finally {
      var said = now;
      now = null;
      ( wrote.get(unit) || [] ).forEach(function(key) {
        if ( ! said.has(key) ) said.set(key, { t: 0, was: values.get(key).t });
      });
      wrote.set(unit, new Set());
      said.forEach(function(s, key) {
        var v = values.get(key), old = v.by.get(unit) || 0;
        var t = keep ? types.join(old, s.t) : s.t;
        if ( t ) { v.by.set(unit, t); wrote.get(unit).add(key); }
        else v.by.delete(unit);
        v.t = t === old ? s.was : keep ? types.join(s.was, t) : types.union(Array.from(v.by.values()));
        if ( v.t !== s.was ) changed(key);
      });
    }
  };

  // A fact about the member `name` as it was seen on an object of class `id`.
  store.writeAt = function(name, id, t, unit) {
    if ( ! t ) return;
    var ids = classes.get(name);
    if ( ! ids ) classes.set(name, ids = new Set());
    ids.add(id);
    store.write(name + '@' + id, t, unit);
  };

  // Every fact about the member `name` of the classes `ok` accepts.
  store.gather = function(name, ok) {
    store.note(name);
    var all = [], ids = classes.get(name);
    if ( ids ) ids.forEach(function(id) {
      var v = ok(id) && values.get(name + '@' + id);
      if ( v ) all.push(v.t);
    });
    return types.union(all);
  };

  store.shape = function(name, keys) {
    var old = shapes.get(name);
    if ( old && old.keys.join() === keys.join() ) return;
    shapes.set(name, { keys: keys, unit: store.unit });
    touched('L:' + name);
  };

  store.keysOf = function(name) {
    store.note('L:' + name);
    var s = shapes.get(name);
    return s ? s.keys : [];
  };

  // The whole store, the files written as numbers.
  store.dump = function() {
    var units = [], at = new Map();
    var n = function(u) {
      var i = at.get(u);
      if ( i === undefined ) at.set(u, i = units.push(u) - 1);
      return i;
    };
    return {
      units:  units,
      values: Array.from(values, function(e) { return [ e[0], Array.from(e[1].by, function(b) { return [ n(b[0]), b[1] ]; }) ]; }),
      readers: Array.from(readers, function(e) { return [ e[0], Array.from(e[1], n) ]; }),
      shapes: Array.from(shapes, function(e) { return [ e[0], e[1].keys, n(e[1].unit) ]; })
    };
  };

  if ( saved ) {
    var unitAt = function(i) { return saved.units[i]; };
    saved.values.forEach(function(e) {
      e[1].forEach(function(b) {
        var at = e[0].indexOf('@');
        if ( at === -1 ) store.write(e[0], b[1], unitAt(b[0]));
        else store.writeAt(e[0].slice(0, at), e[0].slice(at + 1), b[1], unitAt(b[0]));
      });
    });
    saved.readers.forEach(function(e) { readers.set(e[0], new Set(e[1].map(unitAt))); });
    saved.shapes.forEach(function(e) { shapes.set(e[0], { keys: e[1], unit: unitAt(e[2]) }); });
    dirty.clear();
  }

  return store;
}

module.exports = facts;
