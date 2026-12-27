/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp',
  name: 'ModelCompletion',

  documentation: `Completion inside a model: its keys and its axioms', class ids, property
    types, enum and boolean values, and lists of names. Where the cursor stands comes from
    the syntax tree (lib/read/place.js).`,

  requires: [
    'foam.parse.lsp.AxiomCatalog',
    'foam.parse.lsp.CompletionItem'
  ],

  constants: {
    // Cap on the class ids of one list; a longer one is sent as incomplete.
    MAX_CLASSES: 200,
    // The catalog's scope for the objects of a list of the model.
    SCOPES: {
      properties: 'propKey', methods: 'methodKey', actions: 'actionKey', listeners: 'listenerKey',
      sections: 'sectionKey', messages: 'messageKey', values: 'valueKey'
    },
    // What an object's own booleans and enums are read from, outside properties.
    AXIOM_CLASSES: {
      methods: 'foam.lang.Method', actions: 'foam.lang.Action', listeners: 'foam.lang.Listener',
      messages: 'foam.i18n.MessageAxiom'
    },
    MODEL_CLASSES: {
      CLASS: 'foam.lang.Model', ENUM: 'foam.lang.EnumModel', INTERFACE: 'foam.lang.InterfaceModel'
    }
  },

  properties: [
    { name: 'index' },
    { name: 'analyzer' },
    { name: 'catalog', factory: function() { return this.AxiomCatalog.create(); } }
  ],

  methods: [
    function complete(text, position) {
      /** { items, isIncomplete } for the position. */
      var offset = this.analyzer.positionToOffset(text, position);
      var place  = require('../lib/read/place').at(text, offset);
      var none   = { items: [], isIncomplete: false };
      if ( ! place || ! place.model ) return none;
      place.range = { start: this.analyzer.offsetToPosition(text, place.from), end: position };
      place.text = text;
      if ( place.role === 'key' ) return { items: place.code ? [] : this.keyItems_(place), isIncomplete: false };
      var items = this.valueItems_(place);
      return items ? { items: items.slice(0, this.MAX_CLASSES), isIncomplete: items.length > this.MAX_CLASSES } : none;
    },

    // ---- keys ----

    function keyItems_(place) {
      var path = place.path, kind = place.kind, classId;
      var scope = kind === 'model' ? 'topKey' : this.SCOPES[kind];
      if ( kind === 'properties' && path.length === 1 ) {
        var spec = this.index.getRelationshipProperty(this.relationship_(place), path[0] === 'sourceProperty' ? 'source' : 'target');
        classId = spec && spec.propertyClassId;
      }
      if ( scope === 'propKey' && ! classId ) classId = this.propertyClass_(place);

      var entries = [], seen = Object.create(null);
      var add = function(name, detail, type, documentation) {
        if ( seen[name] || place.object.has(name) ) return;
        seen[name] = true;
        entries.push({ name: name, detail: detail, type: type, documentation: documentation });
      };
      if ( scope ) this.catalog.byScope(scope).forEach(function(e) { add(e.name, e.hint); });
      // Any other object that says its class, as a view spec does, takes that class's properties.
      var of = scope ? classId : this.written_(place, 'class');
      if ( ! scope ) {
        of = this.classId_(of);
        if ( ! of && path[path.length - 1] === 'view' ) add('class', 'View class id');
      }
      var declared = function(id, what) {
        if ( ! id ) return;
        var short = id.slice(id.lastIndexOf('.') + 1);
        self.index.getProperties(id).forEach(function(p) {
          add(p.name, short + ' ' + what, p.cls_ && p.cls_.model_ ? p.cls_.model_.name : '', p.documentation);
        });
      };
      var self = this;
      declared(of, 'Property axiom');
      // The slots the catalog does not list, from the class FOAM makes the object into.
      if ( scope === 'topKey' ) declared(this.MODEL_CLASSES[place.model.type], 'axiom');
      else if ( scope === 'valueKey' ) {
        var p = place.model.keys.get('properties');
        if ( p ) require('../lib/read/declarations').elements(p.value, true, false).forEach(function(e) { add(e.name, 'Enum property'); });
      }
      else if ( scope && scope !== 'propKey' ) declared(this.AXIOM_CLASSES[kind], 'axiom');
      else if ( kind === 'args' ) declared('foam.lang.Argument', 'property');
      var tail = place.quote ? '' : require('../lib/read/place').colon(place.text, this.analyzer.positionToOffset(place.text, place.range.end));
      return entries.map(function(e, i) {
        return self.CompletionItem.create({
          label: e.name + ': ',
          kind: self.CompletionItem.KIND_KEYWORD,
          detail: e.detail || '',
          documentation: e.documentation || '',
          labelDetails: e.type ? { detail: e.type } : undefined,
          insertText: e.name + tail,
          sortText: '!' + self.pad_(i),
          preselect: i === 0
        });
      });
    },

    // ---- values ----

    function valueItems_(place) {
      var path = place.path, n = path.length, key = path[n - 1];
      if ( key === '[]' ) {
        var list = path[0];
        if ( n === 2 && ( list === 'requires' || list === 'implements' || list === 'mixins' || list === 'javaImports' ) ) return this.classItems_(place, list);
        if ( n === 2 && ( list === 'tableColumns' || list === 'searchColumns' || list === 'ids' ) ) return this.memberNames_(place, list);
        if ( n === 2 && list === 'exports' ) return this.memberNames_(place, list);
        if ( n === 2 && list === 'imports' ) return this.importItems_(place);
        if ( n === 4 && list === 'sections' && path[2] === 'properties' ) return this.memberNames_(place, 'properties');
        return null;
      }
      var isProperty = place.kind === 'properties';
      if ( isProperty && key === 'class' ) return this.typeItems_(place);
      // An argument's class is nearly always a property type, and may be any class.
      if ( place.kind === 'args' && key === 'class' ) return this.argumentItems_(place);
      if ( key === 'class' || key === 'path' && path[0] === 'requires' ||
           this.index.getClassTypedPropertyNames().indexOf(key) !== -1 ) return this.classItems_(place, key);
      // In a function only an object that says its class is read.
      if ( place.code && ! this.written_(place, 'class') ) return null;
      if ( place.quote && key !== 'value' ) return this.enumItems_(place, this.ownerClass_(place, isProperty), key);

      var owner = this.ownerClass_(place, isProperty);
      // Some booleans of Property are declared without the class.
      var scope = isProperty ? 'propKey' : place.kind === 'model' ? 'topKey' : this.SCOPES[place.kind];
      if ( ! place.quote && /^Boolean/.test(this.catalog.getHint(scope, key)) ) return this.booleanItems_(place);
      if ( isProperty && key === 'value' ) {
        if ( owner === 'foam.lang.Boolean' ) return place.quote ? null : this.booleanItems_(place);
        var of = this.classId_(this.written_(place, 'of'));
        return of && this.enumValueItems_(place, this.index.getEnumValues(of), of);
      }
      return this.enumItems_(place, owner, key);
    },

    function ownerClass_(place, isProperty) {
      /** The class whose properties are the keys of the object at the cursor. */
      if ( isProperty ) return this.propertyClass_(place);
      if ( place.kind === 'model' ) return this.MODEL_CLASSES[place.model.type];
      return this.classId_(this.written_(place, 'class')) ||
        ( place.kind === 'args' ? 'foam.lang.Argument' : this.AXIOM_CLASSES[place.kind] );
    },

    function enumItems_(place, classId, key) {
      /** The values of `classId`'s property `key`, when it is an enum or a boolean. */
      if ( ! classId ) return null;
      var info = this.index.getPropertyInfo(classId, key);
      if ( info.isEnum ) return this.enumValueItems_(place, info.enumValues, info.enumId);
      return info.primitiveKind === 'boolean' && ! place.quote ? this.booleanItems_(place) : null;
    },

    function enumValueItems_(place, values, enumId) {
      var self = this;
      return values.map(function(v) {
        return {
          label: v.name, kind: self.CompletionItem.KIND_ENUM,
          detail: enumId + '.' + v.name + ( v.label ? ' — ' + v.label : '' ),
          textEdit: { range: place.range, newText: place.quote ? v.name : "'" + v.name + "'" },
          sortText: '!' + self.pad_(v.ordinal)
        };
      });
    },

    function booleanItems_(place) {
      var self = this;
      return [ 'true', 'false' ].map(function(v, i) {
        return { label: v, kind: self.CompletionItem.KIND_VALUE, textEdit: { range: place.range, newText: v }, sortText: '!' + i };
      });
    },

    function typeItems_(place) {
      var self = this, usage = this.usage_(), partial = place.partial.toLowerCase();
      var hits = [];
      this.index.getPropertyTypes().forEach(function(t) {
        var match = self.match_(partial, t.name, t.id);
        if ( match !== null ) hits.push({ t: t, match: match, used: usage.counts[t.id] || 0 });
      });
      hits.sort(function(a, b) { return a.match - b.match || b.used - a.used || ( a.t.name < b.t.name ? -1 : 1 ); });
      return hits.map(function(h, i) {
        var t = h.t;
        // Only a foam.lang type is found by its short name.
        var text = t.id.indexOf('foam.lang.') === 0 ? t.name : t.id;
        return {
          label: t.name, kind: self.CompletionItem.KIND_CLASS, detail: t.id, documentation: t.doc,
          labelDetails: { description: t.id.substring(0, t.id.lastIndexOf('.')) },
          textEdit: { range: place.range, newText: place.quote ? text : "'" + text + "'" },
          // The editor filters by this, so a match inside the package needs the whole id.
          filterText: t.name.toLowerCase().indexOf(partial) === 0 ? t.name : t.id,
          sortText: '!' + self.pad_(i)
        };
      });
    },

    function argumentItems_(place) {
      var types = this.typeItems_(place), self = this;
      var listed = new Set(types.map(function(i) { return i.detail; }));
      return types.concat(this.classItems_(place, 'class').filter(function(i) { return ! listed.has(i.label); })
        .map(function(i, n) { i.sortText = '"' + self.pad_(n); return i; }));
    },

    function classItems_(place, slot) {
      /**
       * Class ids, the likely ones first: how the typed text meets the id, then whether the
       * class is of the sort the slot asks for, then how close its package is and how often
       * the loaded models name it.
       */
      var self = this, usage = this.usage_(), partial = place.partial.toLowerCase();
      var pkg = this.packageOf_(place.model.outer || place.model.keys).split('.');
      var fit = this.fit_(place, slot);
      var counts = usage.slots[slot === 'class' || slot === 'path' ? 'view' : slot] || usage.counts;
      var listed = this.listed_(place);
      // A class the file names elsewhere is likely meant here too: by id, or as `this.Name`,
      // which in requires: is the very thing the entry is for.
      var named = new Set(Array.from(place.text.matchAll(/\b[a-z]\w*(?:\.\w+)*\.[A-Z]\w*/g), function(m) { return m[0]; }));
      var used = new Set(Array.from(place.text.matchAll(/\bthis\.([A-Z]\w*)/g), function(m) { return m[1]; }));
      var usedBoost = slot === 'requires' ? 100 : 6, own = this.idOf_(place);
      var hits = [];
      this.index.getAllClassIds().forEach(function(id) {
        var short = id.slice(id.lastIndexOf('.') + 1);
        var match = self.match_(partial, short, id);
        if ( match === null || listed.has(id) ) return;
        var parts = id.split('.'), near = 0;
        while ( near < pkg.length && near < parts.length - 1 && parts[near] === pkg[near] ) near++;
        var score = near * 2 + 2 * Math.log2(1 + ( counts[id] || 0 )) + Math.log2(1 + ( usage.counts[id] || 0 ));
        if ( used.has(short) ) score += usedBoost;
        if ( named.has(id) && id !== own ) score += 8;
        hits.push({ id: id, match: match, fit: fit(id), score: score });
      });
      hits.sort(function(a, b) {
        return a.match - b.match || a.fit - b.fit || b.score - a.score || ( a.id < b.id ? -1 : 1 );
      });
      return hits.slice(0, this.MAX_CLASSES + 1).map(function(h, i) {
        return {
          label: h.id, kind: self.CompletionItem.KIND_CLASS,
          textEdit: { range: place.range, newText: place.quote ? h.id : "'" + h.id + "'" },
          filterText: h.id,
          sortText: '!' + self.pad_(i)
        };
      });
    },

    function listed_(place) {
      /** What the list at the cursor holds already. */
      var out = new Set(), path = place.path;
      var p = path[path.length - 1] === '[]' && place.model.keys.get(path[0]);
      if ( p ) require('../lib/read/declarations').items(p.value).forEach(function(el) {
        if ( el.type !== 'Literal' || typeof el.value !== 'string' ) return;
        var entry = path[0] === 'imports' && require('../lib/importEntry')(el.value);
        out.add(entry ? entry.key : el.value.split(' ')[0]);
      });
      return out;
    },

    function match_(partial, short, id) {
      /** 0 the short name, 1 the start of the name or the id, 2 inside the id, null none. */
      if ( ! partial ) return 0;
      var s = short.toLowerCase(), l = id.toLowerCase();
      if ( s === partial ) return 0;
      if ( s.indexOf(partial) === 0 || l.indexOf(partial) === 0 ) return 1;
      return l.indexOf(partial) === -1 ? null : 2;
    },

    function fit_(place, slot) {
      /** fn(id) -> 0 for a class of the sort `slot` asks for, else 1. */
      var self = this;
      if ( slot === 'implements' || slot === 'extends' ) {
        var interfaces = new Set(this.index.getInterfaceIds());
        var want = slot === 'implements' || place.model.type === 'INTERFACE';
        return function(id) { return interfaces.has(id) === want ? 0 : 1; };
      }
      if ( slot === 'of' && /Enum$/.test(this.written_(place, 'class') || '') ) {
        return function(id) { var m = self.rawModel_(id); return m && m.values ? 0 : 1; };
      }
      return function() { return 0; };
    },

    function rawModel_(id) {
      return foam.USED[id] || foam.UNUSED[id];
    },

    function usage_() {
      /**
       * { counts: class id -> how often the loaded models name it, exports: name -> a class
       * that exports it }. Kept with the index's caches.
       */
      var cached = this.index.cache_.completionUsage;
      if ( cached ) return cached;
      var counts = Object.create(null), exports = new Map(), imports = Object.create(null);
      var slots = Object.create(null);
      [ 'extends', 'implements', 'requires', 'of', 'view' ].forEach(function(k) { slots[k] = Object.create(null); });
      var count = function(id, slot) {
        if ( typeof id !== 'string' || ! id ) return;
        if ( id.indexOf('.') === -1 ) id = 'foam.lang.' + id;
        counts[id] = ( counts[id] || 0 ) + 1;
        if ( slot ) slots[slot][id] = ( slots[slot][id] || 0 ) + 1;
      };
      var self = this;
      this.index.getAllClassIds().forEach(function(id) {
        var m = self.rawModel_(id);
        if ( ! m ) return;
        count(m.extends, 'extends');
        [ 'implements', 'requires' ].forEach(function(k) {
          ( Array.isArray(m[k]) ? m[k] : [] ).forEach(function(r) { count(typeof r === 'string' ? r.split(' ')[0] : r && r.path, k); });
        });
        ( Array.isArray(m.imports) ? m.imports : [] ).forEach(function(e) {
          var entry = typeof e === 'string' && require('../lib/importEntry')(e);
          if ( entry ) imports[entry.key] = ( imports[entry.key] || 0 ) + 1;
        });
        ( Array.isArray(m.properties) ? m.properties : [] ).forEach(function(p) {
          if ( ! p || typeof p !== 'object' ) return;
          count(p.class);
          if ( typeof p.of === 'string' ) count(p.of, 'of');
          count(typeof p.view === 'string' ? p.view : p.view && p.view.class, 'view');
        });
        ( Array.isArray(m.exports) ? m.exports : [] ).forEach(function(e) {
          if ( typeof e !== 'string' ) return;
          var words = e.split(/(?:^|\s+)as\s+/);
          var name = words.length > 1 ? words[1] : words[0];
          if ( name && ! exports.has(name) ) exports.set(name, id);
        });
      });
      return this.index.cache_.completionUsage = { counts: counts, slots: slots, exports: exports, imports: imports };
    },

    // ---- names ----

    function memberNames_(place, list) {
      /** The names the model and its parents declare, for a list that names members. */
      var decl = require('../lib/read/declarations');
      var keys = place.model.keys, self = this;
      var written = place.partial.split(' as ')[0].toLowerCase();
      // An inner class is not looked up by its bare name.
      var classId = place.model.outer ? null : this.idOf_(place);
      var names = new Map();
      var add = function(kind, name, type) {
        if ( name && ! names.has(name) ) names.set(name, { kind: kind, type: type });
      };
      var mine = new Set();
      var own = function(k) {
        var p = keys.get(k);
        return p ? decl.elements(p.value, k !== 'methods', false).map(function(e) { return e.name; }) : [];
      };
      var kinds = list === 'exports' ? [ 'Property', 'Method', 'Action', 'Listener' ] :
        list === 'tableColumns' ? [ 'Property', 'Action' ] : [ 'Property' ];
      // A parent the file names has the members a class not loaded yet will get.
      var from = classId && this.index.classExists(classId) ? [ classId ] :
        [ decl.str(( keys.get('extends') || {} ).value) || 'foam.lang.FObject' ];
      var get = { Property: 'getProperties', Method: 'getMethods', Action: 'getActions' };
      kinds.forEach(function(kind) {
        if ( get[kind] ) from.forEach(function(id) {
          self.index[get[kind]](id).forEach(function(a) {
            add(kind, a.name, kind === 'Property' && a.cls_ && a.cls_.model_ ? a.cls_.model_.name : null);
          });
        });
        own(kind === 'Property' ? 'properties' : kind.toLowerCase() + 's').forEach(function(name) { mine.add(name); add(kind, name); });
      });
      var items = [];
      names.forEach(function(v, name) {
        if ( written && name.toLowerCase().indexOf(written) === -1 ) return;
        var type = v.type || v.kind;
        items.push({
          label: name,
          kind: v.kind === 'Action' && list === 'tableColumns' ? 3 : self.CompletionItem.KIND_PROPERTY,
          detail: list === 'exports' || v.kind === 'Action' ? v.kind : type + ' Property',
          // A property the registry does not know yet has no type to show.
          labelDetails: list !== 'exports' && v.type ? { detail: ': ' + v.type } : undefined,
          textEdit: { range: place.range, newText: place.quote ? name : "'" + name + "'" },
          filterText: name,
          // The model's own members first, private names last.
          sortText: '!' + ( /_$/.test(name) ? 2 : mine.has(name) ? 0 : 1 ) + name.toLowerCase()
        });
      });
      return items;
    },

    function importItems_(place) {
      var self = this, partial = place.partial.toLowerCase(), items = [];
      var usage = this.usage_(), listed = this.listed_(place);
      // The names the file reads off `this` first, then the ones most models import.
      var used = new Set(Array.from(place.text.matchAll(/\bthis\.(\w+)/g), function(m) { return m[1]; }));
      var names = Array.from(usage.exports.keys()).sort(function(a, b) {
        return used.has(b) - used.has(a) || ( usage.imports[b] || 0 ) - ( usage.imports[a] || 0 ) || ( a < b ? -1 : 1 );
      });
      names.forEach(function(name) {
        var by = usage.exports.get(name);
        if ( listed.has(name) || partial && name.toLowerCase().indexOf(partial) === -1 ) return;
        items.push({
          label: name, kind: self.CompletionItem.KIND_PROPERTY, detail: 'exported by ' + by,
          textEdit: { range: place.range, newText: place.quote ? name : "'" + name + "'" },
          filterText: name,
          sortText: '!' + self.pad_(items.length)
        });
      });
      return items;
    },

    // ---- what the model says ----

    function written_(place, key) {
      /** The string the object at the cursor writes under `key`. */
      var p = place.object.get(key);
      return p && require('../lib/read/declarations').str(p.value);
    },

    function classId_(name) {
      /** A written class name as a loaded class's id, or null. */
      if ( ! name ) return null;
      if ( name.indexOf('.') === -1 && this.index.classExists('foam.lang.' + name) ) return 'foam.lang.' + name;
      return this.index.classExists(name) ? name : null;
    },

    function propertyClass_(place) {
      /** The class of the property object at the cursor: the one written, else the parent's, else String. */
      var name = this.written_(place, 'class');
      if ( name ) return this.classId_(name);
      var parent = this.classId_(require('../lib/read/declarations').str(( place.model.keys.get('extends') || {} ).value));
      var cls = parent && this.index.getClass(parent);
      var p = cls && cls.getAxiomByName && cls.getAxiomByName(this.written_(place, 'name') || '');
      return p && p.cls_ && p.cls_.id ? p.cls_.id : 'foam.lang.String';
    },

    function idOf_(place) {
      var decl = require('../lib/read/declarations'), keys = place.model.keys;
      return decl.str(( keys.get('refines') || {} ).value) || decl.idOf(place.model.type, keys);
    },

    function packageOf_(keys) {
      var decl = require('../lib/read/declarations');
      var refines = decl.str(( keys.get('refines') || {} ).value);
      return decl.str(( keys.get('package') || {} ).value) ||
        ( refines ? refines.slice(0, refines.lastIndexOf('.')) : '' );
    },

    function relationship_(place) {
      var decl = require('../lib/read/declarations'), keys = place.model.keys;
      var str = function(k) { return decl.str(( keys.get(k) || {} ).value); };
      return { type_: place.model.type, sourceModel: str('sourceModel'), targetModel: str('targetModel'), cardinality: str('cardinality') };
    },

    function pad_(i) {
      return String(100000 + i).slice(1);
    }
  ]
});
