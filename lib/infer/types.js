/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// What a value can be: a small set of atoms, stored as one number. 0 is nothing known,
// TOP is too many to say. An atom is { k, id, el }, `el` what an array, DAO, promise or
// slot holds. Kinds: i object of a class | s `this` of a class | w object widened to a
// common ancestor | c class object | v view spec | n namespace | a array | p promise |
// f function | o object literal | x context | l library object | m method taken from an
// object | r the resolve of a `new Promise`.

var TOP = 1;
var MAX_DEPTH = 3, MAX_LITERALS = 12, MAX_ATOMS = 90;

function isObject(a) { return a.k === 'i' || a.k === 's' || a.k === 'w'; }

// `classes` answers isA() and common(); `cap` is the most classes one value keeps apart.
// `saved` is what save() gave: every number means what it meant then.
function types(classes, cap, saved) {
  var atoms = [ null ], atomIds = new Map(), sets = [ [], null ], setIds = new Map([ [ '', 0 ] ]), depth = [ 0, 0 ];
  var joins = new Map();

  function atom(k, id, el) {
    var key = k + '|' + id + '|' + ( el || 0 ), i = atomIds.get(key);
    if ( i === undefined ) { i = atoms.push({ k: k, id: id, el: el || 0 }) - 1; atomIds.set(key, i); }
    return i;
  }

  function intern(list) {
    list.sort(function(a, b) { return a - b; });
    var key = list.join(), t = setIds.get(key);
    if ( t === undefined ) {
      t = sets.push(list) - 1;
      setIds.set(key, t);
      depth[t] = list.reduce(function(d, i) { return Math.max(d, atoms[i].el ? 1 + depth[atoms[i].el] : 0); }, 0);
    }
    return t;
  }

  if ( saved ) {
    saved.atoms.forEach(function(a) { if ( a ) atom(a[0], a[1], a[2]); });
    saved.sets.forEach(function(s, t) { if ( t > 1 ) intern(s.slice()); });
  }

  function of(k, id, el) {
    // An array of an array of an array of ... would never stop growing.
    if ( el && ( el === TOP || depth[el] >= MAX_DEPTH ) ) el = 0;
    return intern([ atom(k, id, el) ]);
  }

  // One atom per kind and class, and few of them.
  function shrink(list) {
    var byName = new Map();
    list.forEach(function(i) {
      var a = atoms[i], key = a.k + '|' + a.id, b = byName.get(key);
      if ( b === undefined ) byName.set(key, i);
      else if ( b !== i ) byName.set(key, atom(a.k, a.id, join(atoms[b].el, a.el)));
    });
    var out = Array.from(byName.values());
    var wide = out.filter(function(i) { return atoms[i].k === 'w'; });
    if ( wide.length ) out = out.filter(function(i) {
      return ! isObject(atoms[i]) || atoms[i].k === 'w' || ! wide.some(function(w) { return classes.isA(atoms[i].id, atoms[w].id); });
    });
    var objects = out.filter(function(i) { return isObject(atoms[i]); });
    if ( objects.length > cap ) {
      var el = objects.reduce(function(t, i) { return join(t, atoms[i].el); }, 0);
      out = out.filter(function(i) { return ! isObject(atoms[i]); });
      out.push(atom('w', classes.common(objects.map(function(i) { return atoms[i].id; })), el));
    }
    var literals = out.filter(function(i) { return atoms[i].k === 'o'; });
    var plainObject = atomIds.get('l|Object|0');
    if ( literals.length > MAX_LITERALS || literals.length && out.indexOf(plainObject) !== -1 ) {
      out = out.filter(function(i) { return atoms[i].k !== 'o'; });
      var any = atom('l', 'Object');
      if ( out.indexOf(any) === -1 ) out.push(any);
    }
    [ [ 'c', 'foam.lang.FObject' ], [ 'v', 'foam.u2.Element' ] ].forEach(function(kt) {
      var same = out.filter(function(i) { return atoms[i].k === kt[0]; });
      if ( same.length > cap * 2 || same.length > 1 && same.some(function(i) { return atoms[i].id === kt[1]; }) ) {
        out = out.filter(function(i) { return atoms[i].k !== kt[0]; });
        out.push(atom(kt[0], kt[1]));
      }
    });
    return out.length > MAX_ATOMS ? TOP : intern(out);
  }

  function join(a, b) {
    if ( a === b || ! b ) return a;
    if ( ! a ) return b;
    if ( a === TOP || b === TOP ) return TOP;
    var key = a < b ? a * 4194304 + b : b * 4194304 + a, r = joins.get(key);
    if ( r === undefined ) {
      // Shrinking joins what the atoms hold, which may ask for this same pair.
      joins.set(key, TOP);
      r = shrink(Array.from(new Set(sets[a].concat(sets[b]))));
      joins.set(key, r);
    }
    return r;
  }

  // The join of a list at once: it does not depend on the order, as a join of joins does.
  function union(list) {
    list = Array.from(new Set(list)).filter(Boolean);
    if ( list.length < 3 ) return join(list[0] || 0, list[1] || 0);
    if ( list.indexOf(TOP) !== -1 ) return TOP;
    return shrink(Array.from(new Set(list.flatMap(function(t) { return sets[t]; }))));
  }

  function each(t, f) { if ( t > 1 ) sets[t].forEach(function(i) { f(atoms[i], i); }); }

  function map(t, f) {
    var r = 0;
    each(t, function(a, i) { r = join(r, f(a, i)); });
    return r;
  }

  function keep(t, f) { return t > 1 ? intern(sets[t].filter(function(i) { return f(atoms[i]); })) : 0; }

  function single(i) { return intern([ i ]); }

  // `this` is a plain object once it leaves its method.
  function plain(t) {
    return t === TOP ? TOP : map(t, function(a, i) { return a.k === 's' ? of('i', a.id, a.el) : single(i); });
  }

  // What the values of kind `k` (any kind with no `k`) hold.
  function el(t, k) { return map(t, function(a) { return ! k || a.k === k ? a.el : 0; }); }

  // A name for a type that is the same in every run.
  function show(t) {
    if ( t === TOP ) return '*';
    return t ? sets[t].map(function(i) {
      var a = atoms[i];
      return a.k + ':' + a.id + ( a.el ? '<' + show(a.el) + '>' : '' );
    }).sort().join('|') : '';
  }

  function save() {
    return { atoms: atoms.map(function(a) { return a && [ a.k, a.id, a.el ]; }), sets: sets };
  }

  return { of: of, join: join, union: union, each: each, map: map, keep: keep, single: single, plain: plain, el: el, show: show, save: save };
}

module.exports = { types: types, TOP: TOP, isObject: isObject };
