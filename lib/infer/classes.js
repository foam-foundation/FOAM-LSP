/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The classes of a project as its files declare them: plain records, so that they can be
// stored, and the questions inference asks of them. No FOAM registry is used.
//
// records(tree) -> [ { id, kind, refines, ext, mix, early (of mix), impl, members: { name: member } } ]
// A member is { k, cls, of, target, key, path, args, type, returns }, k one of 'property',
// 'method', 'action', 'listener', 'constant', 'message', 'value', 'import', 'requires',
// 'class', 'topic'.

var decl  = require('../read/declarations');
var order = require('../memberOrder');
var str = decl.str, keys = decl.keys, items = decl.items, constantize = decl.constantize;

var own = Object.prototype.hasOwnProperty;

var KINDS = { properties: 'property', methods: 'method', actions: 'action', listeners: 'listener',
  constants: 'constant', messages: 'message', values: 'value', imports: 'import', requires: 'requires',
  classes: 'class', topics: 'topic' };

// The `args:` of a method, as [ [ type, name ] ]: a list of objects, or one string.
function argsOf(node) {
  if ( ! node ) return undefined;
  var text = str(node);
  if ( text !== undefined ) {
    return text.split(',').map(function(a) {
      var p = a.trim().split(/\s+/);
      return p.length === 2 ? p : [ '', p[0] ];
    });
  }
  return items(node).map(function(el) {
    if ( el.type !== 'ObjectExpression' ) return [ '', str(el) || '' ];
    var k = keys(el);
    return [ k.get('type') && str(k.get('type').value) || '', k.get('name') && str(k.get('name').value) || '' ];
  });
}

function propertyOf(object) {
  var k = keys(object), out = { k: 'property' };
  var text = function(key) { var p = k.get(key); return p && str(p.value); };
  [ [ 'cls', 'class' ], [ 'of', 'of' ], [ 'target', 'target' ], [ 'targetModel', 'targetModel' ] ].forEach(function(f) {
    var v = text(f[1]);
    if ( v ) out[f[0]] = v;
  });
  return out;
}

// What a list says of a member written as `node`.
function memberOf(kind, node) {
  var m = { k: kind };
  if ( node.type !== 'ObjectExpression' ) return m;
  if ( kind === 'property' ) return propertyOf(node);
  var k = keys(node), type = k.get('type') && str(k.get('type').value);
  if ( k.get('args') ) m.args = argsOf(k.get('args').value);
  if ( type ) m.type = type;
  return m;
}

function addList(model, list, node) {
  var kind = KINDS[list], members = model.members;
  var add = function(name, m) { if ( ! own.call(members, name) ) members[name] = m; };
  if ( list === 'imports' ) return decl.aliases(node).forEach(function(e) { add(e.name, { k: kind, key: e.target }); });
  if ( list === 'requires' ) return decl.aliases(node, true).forEach(function(e) { add(e.name, { k: kind, path: e.target }); });
  decl.elements(node, list !== 'methods', list === 'constants' || list === 'values').forEach(function(e) {
    if ( list === 'values' && e.node.type === 'ObjectExpression' && keys(e.node).has('transitions') ) model.machine = true;
    add(list === 'messages' ? constantize(e.name) : e.name, memberOf(kind, e.node));
  });
}

// The id of a model by its keys: the class it refines, or its own inside `outer`.
function idOf(type, k, outer) {
  var text = function(key) { var p = k.get(key); return p && str(p.value); };
  return text('refines') || ( outer ? text('name') && outer + '.' + text('name') : decl.idOf(type, k) );
}

// `top`: the id of the model that `object` is written inside, itself or through others.
function record(type, object, outer, out, top) {
  var k = keys(object);
  var text = function(key) { var p = k.get(key); return p && str(p.value) || ''; };
  if ( type === 'RELATIONSHIP' ) { relationship(text, out); return; }
  var id = idOf(type, k, outer), refines = text('refines');
  if ( ! id ) return;
  var m = { id: id, kind: type, members: {} };
  if ( refines ) m.refines = true;
  if ( top ) m.top = top;
  if ( text('extends') ) m.ext = text('extends');
  [ [ 'mix', 'mixins' ], [ 'impl', 'implements' ] ].forEach(function(f) {
    var l = k.get(f[1]) ? decl.ids(k.get(f[1]).value) : [];
    if ( l.length ) m[f[0]] = l;
  });
  var early = decl.earlyMixins(k.get('mixins') && k.get('mixins').value);
  if ( early.length ) m.early = early;
  Object.keys(KINDS).forEach(function(list) {
    if ( k.get(list) ) addList(m, list, k.get(list).value);
  });
  out.push(m);
  var inner = k.get('classes');
  if ( inner ) items(inner.value).forEach(function(el) {
    if ( el.type === 'ObjectExpression' ) record('CLASS', el, id, out, top || id);
  });
  decl.generated({ model: object }, { k: type, id: id, refines: refines }).forEach(function(r) {
    out.push({ id: r.id, kind: 'CLASS', impl: r.impl, members: { delegate: { k: 'property', cls: 'FObjectProperty', of: id } } });
  });
}

// The members a relationship gives its two classes.
function relationship(text, out) {
  var source = text('sourceModel'), target = text('targetModel');
  var forward = text('forwardName'), inverse = text('inverseName'), many = text('cardinality') === '*:*';
  var add = function(id, name, member) {
    var members = {};
    members[name] = member;
    out.push({ id: id, kind: 'CLASS', refines: true, members: members });
  };
  if ( source && target && forward ) add(source, forward, { k: 'property', target: target,
    cls: many ? 'foam.dao.ManyToManyRelationshipProperty' : 'foam.dao.OneToManyRelationshipProperty', targetModel: target });
  if ( source && target && inverse ) add(target, inverse, many ?
    { k: 'property', cls: 'foam.dao.ManyToManyRelationshipProperty', targetModel: source } :
    { k: 'property', cls: 'foam.lang.Reference', of: source });
}

function records(root) {
  var out = [];
  decl.calls(root).forEach(function(c) { record(c.type, c.model, '', out); });
  return out;
}

// The questions, over all records. Every answer is remembered, so the records do not
// change while a table is in use. `missed` takes the names asked for and not found.
function table(all, missed) {
  missed = missed || new Set();
  var byId = new Map(), shorts = new Map(), namespaces = new Set();
  // FOAM installs a refinement after the class, wherever its file stands.
  var classes = all.filter(function(m) { return ! m.refines; });
  var declared = new Set(classes.filter(function(m) { return ! m.top; }).map(function(m) { return m.id; }));
  // FOAM knows foam.lang.X as X too: a refinement of X, and what is written inside it, is X's.
  var longId = function(m) {
    var top = m.top || m.id;
    return ! declared.has(top) && declared.has('foam.lang.' + top) ? 'foam.lang.' + m.id : m.id;
  };
  classes.concat(all.filter(function(m) { return m.refines; })).forEach(function(m) {
    var id = longId(m), c = byId.get(id);
    if ( ! c ) byId.set(id, c = { id: id, kind: null, ext: null, mix: [], early: [], impl: [], members: Object.create(null) });
    if ( ! m.refines ) { c.kind = m.kind; c.ext = m.ext || null; }
    // An app declares enums with calls of its own, which extend FOAM's enum classes.
    if ( ! c.ext && m.kind !== 'CLASS' && Object.values(m.members).some(function(x) { return x.k === 'value'; }) ) {
      c.ext = m.machine ? 'foam.lang.StateMachineEnum' : 'foam.lang.AbstractEnum';
    }
    c.mix = c.mix.concat(m.mix || []);
    c.early = c.early.concat(m.early || []);
    c.impl = c.impl.concat(m.impl || []);
    for ( var name in m.members ) {
      // A refinement changes what it writes about a member and keeps the rest.
      c.members[name] = own.call(c.members, name) ? Object.assign({}, c.members[name], m.members[name]) : m.members[name];
    }
  });
  byId.forEach(function(c, id) {
    var parts = id.split('.');
    for ( var i = 1 ; i < parts.length ; i++ ) namespaces.add(parts.slice(0, i).join('.'));
  });

  function memo(f) {
    var m = new Map();
    return function(a, b) {
      var key = b === undefined ? a : a + '\0' + b, r = m.get(key);
      if ( r === undefined ) {
        // A class that extends itself through others must not ask for itself for ever.
        m.set(key, null);
        r = f(a, b);
        if ( r === undefined ) r = null;
        m.set(key, r);
      }
      return r;
    };
  }

  function has(id) { return byId.has(id); }

  function full(name) {
    if ( ! name ) return null;
    if ( has(name) ) return name;
    if ( has('foam.lang.' + name) ) return 'foam.lang.' + name;
    if ( shorts.has(name) ) return shorts.get(name);
    missed.add(name);
    return null;
  }

  var parents = memo(function(id) {
    var c = byId.get(id);
    if ( ! c || c.kind === 'LIB' ) return [];
    var up = c.ext && full(c.ext);
    if ( id !== 'foam.lang.FObject' && ( ! up || up === id ) ) up = 'foam.lang.FObject';
    return c.mix.concat(c.impl).map(full).concat(up).filter(function(p) { return p && p !== id && has(p); });
  });

  var ancestors = memo(function(id) {
    var seen = new Set();
    var up = function(i) { if ( ! seen.has(i) ) { seen.add(i); parents(i).forEach(up); } };
    up(id);
    return seen;
  });

  function isA(id, sup) { var a = ancestors(id); return !! a && a.has(sup); }

  var chain = memo(function(id) {
    var out = [];
    for ( var i = id ; i && out.indexOf(i) === -1 ; ) {
      out.push(i);
      var c = byId.get(i);
      i = i === 'foam.lang.FObject' ? null : full(c && c.ext) || 'foam.lang.FObject';
    }
    return out;
  });

  // The class that stands for several: the nearest they all extend, else an interface
  // they all are.
  function common(ids) {
    var list = chain(ids.slice().sort()[0]).filter(function(x) { return ids.every(function(i) { return isA(i, x); }); });
    if ( list[0] && list[0] !== 'foam.lang.FObject' ) return list[0];
    return [ 'foam.dao.DAO', 'foam.dao.Sink', 'foam.mlang.predicate.Predicate', 'foam.mlang.Expr' ].find(function(x) {
      return ids.every(function(i) { return isA(i, x); });
    }) || 'foam.lang.FObject';
  }

  var constants = memo(function(id) {
    var out = Object.create(null), members = byId.get(id).members;
    [ 'property', 'action', 'constant', 'value' ].forEach(function(kind) {
      for ( var name in members ) if ( members[name].k === kind ) {
        var c = constantize(name);
        if ( c !== name && ! out[c] ) out[c] = name;
      }
    });
    return out;
  });

  // Where a class takes its members from, the one that wins first.
  var sourcesOf = memo(function(id) {
    return order.sources(id, function(i) {
      var c = byId.get(i);
      return c && {
        rows:        [ c ],
        isInterface: c.kind === 'INTERFACE',
        listed:      function(rows, key) { return c[key].map(full).filter(Boolean); },
        superId:     function() { return c.kind === 'LIB' ? null : chain(i)[1]; }
      };
    });
  });

  // { owner, name, m, alias } of the member `name` of a class or of one above it, else null.
  // `alias`: asked by the constant name of the member `name`.
  var find = memo(function(id, name) {
    var constant = /^[A-Z][A-Z0-9_]*$/.test(name);
    return order.first(id, sourcesOf(id), function(s) {
      var members = byId.get(s.id).members, alias = ! own.call(members, name);
      var written = alias ? constant && constants(s.id)[name] : name;
      return written && { isMethod: members[written].k === 'method', owner: s.id, name: written, m: members[written], alias: alias };
    });
  });

  // The class of a property: { cls, of, target, targetModel } as the class or one above
  // writes them.
  var property = memo(function(id, name) {
    var f = find(id, name);
    if ( ! f || f.m.k !== 'property' ) return null;
    if ( f.m.cls ) return f.m;
    // An override that states no class keeps the class of the property it overrides.
    var above = sourcesOf(f.owner).find(function(s) { return s.id !== f.owner && own.call(byId.get(s.id).members, f.name); });
    return Object.assign({}, above && property(above.id, f.name), f.m);
  });

  // The names a class writes short: requires and inner classes.
  var classNames = memo(function(id) {
    var out = Object.create(null);
    sourcesOf(id).slice().reverse().forEach(function(s) {
      var members = byId.get(s.id).members;
      for ( var name in members ) {
        var m = members[name];
        if ( m.k === 'requires' ) out[name] = full(m.path);
        else if ( m.k === 'class' ) out[name] = full(s.id + '.' + name);
      }
    });
    return out;
  });

  // The classes that declare a member of this name.
  var owners = null;
  function ownersOf(name) {
    if ( ! owners ) {
      owners = new Map();
      byId.forEach(function(c) {
        for ( var n in c.members ) {
          if ( ! owners.has(n) ) owners.set(n, []);
          owners.get(n).push(c.id);
        }
      });
    }
    return owners.get(name) || [];
  }

  // What a type written as a name means: { k, id, array }, as in `args: 'Context x'`.
  var typeName = memo(function(text) {
    var s = String(text).trim(), array = /\[\]$/.test(s);
    if ( array ) s = s.slice(0, -2);
    var t = /^(Context|foam\.core\.X|foam\.lang\.X|X)$/.test(s) ? { k: 'x', id: '' } :
      /^(String|Boolean|boolean|Integer|int|Long|long|Double|double|Float|float|Number|Date|Any|Object|Map|List|Void|void)$/.test(s) ? { k: 'l', id: s } :
      full(s) ? { k: 'i', id: full(s) } : s === 'DAO' && has('foam.dao.DAO') ? { k: 'i', id: 'foam.dao.DAO' } : null;
    return t && { k: t.k, id: t.id, array: array };
  });

  // Property classes are written by their short names.
  byId.forEach(function(c, id) {
    var short = id.slice(id.lastIndexOf('.') + 1);
    if ( ! shorts.has(short) && isA(id, 'foam.lang.Property') ) shorts.set(short, id);
  });

  return { missed: missed, has: has, full: full, isA: isA, common: common, find: find, property: property,
    classNames: classNames, ownersOf: ownersOf, typeName: typeName,
    superOf: function(id) { return chain(id)[1]; },
    kind: function(id) { var c = byId.get(id); return c && c.kind; },
    isNamespace: function(name) { return namespaces.has(name); } };
}

module.exports = { records: records, table: table, idOf: idOf };
