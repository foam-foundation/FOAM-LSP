/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// The classes of a project as its files declare them: plain records, so that they can be
// stored, and the questions inference asks of them. No FOAM registry is used.
//
// records(tree) -> [ { id, kind, refines, ext, mix, impl, members: { name: member } } ]
// A member is { k, cls, of, target, key, path, args, type, returns }, k one of 'property',
// 'method', 'action', 'listener', 'constant', 'message', 'value', 'import', 'requires',
// 'class', 'topic'.

var decl = require('../read/declarations');
var str = decl.str, keys = decl.keys, items = decl.items, constantize = decl.constantize;

var KINDS = { properties: 'property', methods: 'method', actions: 'action', listeners: 'listener',
  constants: 'constant', messages: 'message', values: 'value', imports: 'import', requires: 'requires',
  classes: 'class', topics: 'topic' };

function listed(node) {
  return items(node).map(function(el) {
    var path = el.type === 'ObjectExpression' && keys(el).get('path');
    return str(path ? path.value : el);
  }).filter(Boolean);
}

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

function addList(model, list, node) {
  var kind = KINDS[list], members = model.members;
  var add = function(name, m) { if ( name && ! Object.prototype.hasOwnProperty.call(members, name) ) members[name] = m; };
  if ( list === 'imports' || list === 'requires' ) {
    items(node).forEach(function(el) {
      var s = str(el);
      if ( ! s ) return;
      var parts = s.trim().replace('?', '').split(/\s+as\s+/);
      var alias = parts[1] || ( list === 'requires' ? parts[0].split('.').pop() : parts[0] );
      add(alias, list === 'imports' ? { k: kind, key: parts[0] } : { k: kind, path: parts[0] });
    });
    return;
  }
  if ( ( list === 'constants' || list === 'values' ) && node.type === 'ObjectExpression' ) {
    keys(node).forEach(function(p, name) { add(name, { k: kind }); });
    return;
  }
  items(node).forEach(function(el) {
    if ( list === 'values' && el.type === 'ObjectExpression' && keys(el).has('transitions') ) model.machine = true;
    if ( el.type === 'FunctionExpression' ) { if ( el.id ) add(el.id.name, { k: kind }); return; }
    if ( el.type === 'ArrayExpression' ) { add(str(el.elements[0]), { k: kind }); return; }
    if ( el.type !== 'ObjectExpression' ) {
      if ( list !== 'methods' ) add(str(el), { k: kind });
      return;
    }
    var k = keys(el), name = k.get('name') && str(k.get('name').value);
    if ( list === 'properties' ) { add(name, propertyOf(el)); return; }
    var m = { k: kind };
    var args = k.get('args') && argsOf(k.get('args').value);
    if ( args ) m.args = args;
    var type = k.get('type') && str(k.get('type').value);
    if ( type ) m.type = type;
    add(list === 'messages' && name ? constantize(name) : name, m);
  });
}

function record(type, object, outer, out) {
  var k = keys(object);
  var text = function(key) { var p = k.get(key); return p && str(p.value) || ''; };
  if ( type === 'RELATIONSHIP' ) { relationship(text, out); return; }
  var name = text('name'), pkg = text('package'), refines = text('refines');
  var id = refines || ( outer ? outer + '.' + name : pkg && type !== 'LIB' ? pkg + '.' + name : name );
  if ( ! id ) return;
  var m = { id: id, kind: type, members: {} };
  if ( refines ) m.refines = true;
  if ( text('extends') ) m.ext = text('extends');
  [ [ 'mix', 'mixins' ], [ 'impl', 'implements' ] ].forEach(function(f) {
    var l = k.get(f[1]) ? listed(k.get(f[1]).value) : [];
    if ( l.length ) m[f[0]] = l;
  });
  Object.keys(KINDS).forEach(function(list) {
    if ( k.get(list) ) addList(m, list, k.get(list).value);
  });
  out.push(m);
  var inner = k.get('classes');
  if ( inner ) items(inner.value).forEach(function(el) {
    if ( el.type === 'ObjectExpression' ) record('CLASS', el, id, out);
  });
  // An interface with a proxy or a client has a class for each.
  if ( type === 'INTERFACE' && ! refines ) [ [ 'proxy', 'Proxy' ], [ 'client', 'Client' ] ].forEach(function(p) {
    var v = k.get(p[0]);
    if ( v && v.value.value ) out.push({ id: pkg + '.' + p[1] + name, kind: 'CLASS', impl: [ id ],
      members: { delegate: { k: 'property', cls: 'FObjectProperty', of: id } } });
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

var own = Object.prototype.hasOwnProperty;

// The questions, over all records. Every answer is remembered, so the records do not
// change while a table is in use.
function table(all) {
  var byId = new Map(), shorts = new Map(), namespaces = new Set();
  // FOAM installs a refinement after the class, wherever its file stands.
  var classes = all.filter(function(m) { return ! m.refines; });
  classes.concat(all.filter(function(m) { return m.refines; })).forEach(function(m) {
    var c = byId.get(m.id);
    if ( ! c ) byId.set(m.id, c = { id: m.id, kind: null, ext: null, mix: [], impl: [], members: Object.create(null) });
    if ( ! m.refines ) { c.kind = m.kind; c.ext = m.ext || null; }
    // An app declares enums with calls of its own, which extend FOAM's enum classes.
    if ( ! c.ext && m.kind !== 'CLASS' && Object.values(m.members).some(function(x) { return x.k === 'value'; }) ) {
      c.ext = m.machine ? 'foam.lang.StateMachineEnum' : 'foam.lang.AbstractEnum';
    }
    c.mix = c.mix.concat(m.mix || []);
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
    return shorts.get(name) || null;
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

  // { owner, name, m, alias } of the member `name` of a class or of one above it, else null.
  // `alias`: asked by the constant name of the member `name`.
  var find = memo(function(id, name) {
    var constant = /^[A-Z][A-Z0-9_]*$/.test(name), seen = new Set();
    var up = function(i) {
      if ( seen.has(i) ) return null;
      seen.add(i);
      var c = byId.get(i);
      if ( ! c ) return null;
      if ( own.call(c.members, name) ) return { owner: i, name: name, m: c.members[name], alias: false };
      var written = constant && constants(i)[name];
      if ( written ) return { owner: i, name: written, m: c.members[written], alias: true };
      var p = parents(i);
      for ( var n = 0 ; n < p.length ; n++ ) { var r = up(p[n]); if ( r ) return r; }
      return null;
    };
    return up(id);
  });

  // The class of a property: { cls, of, target, targetModel } as the class or one above
  // writes them.
  var property = memo(function(id, name) {
    var f = find(id, name);
    if ( ! f || f.m.k !== 'property' ) return null;
    if ( f.m.cls ) return f.m;
    // An override that states no class keeps the class of the property it overrides.
    var above = parents(f.owner).map(function(p) { return property(p, f.name); }).find(Boolean);
    return above ? Object.assign({}, above, f.m) : f.m;
  });

  // The names a class writes short: requires and inner classes.
  var classNames = memo(function(id) {
    var out = Object.create(null);
    parents(id).forEach(function(p) { Object.assign(out, classNames(p)); });
    var c = byId.get(id);
    if ( c ) for ( var name in c.members ) {
      var m = c.members[name];
      if ( m.k === 'requires' ) out[name] = full(m.path);
      else if ( m.k === 'class' ) out[name] = full(id + '.' + name);
    }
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

  return { has: has, full: full, parents: parents, isA: isA, common: common, find: find, property: property,
    classNames: classNames, ownersOf: ownersOf, typeName: typeName,
    kind: function(id) { var c = byId.get(id); return c && c.kind; },
    isNamespace: function(name) { return namespaces.has(name); } };
}

module.exports = { records: records, table: table };
