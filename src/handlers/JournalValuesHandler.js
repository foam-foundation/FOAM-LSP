/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp.handlers',
  name: 'JournalValuesHandler',

  documentation: `Serves the custom foam/journalValues request: for each row
    of the named journals, the EFFECTIVE value of one property. A journal row
    stores only what it sets; every other property takes the model's default,
    and an Enum is stored as its ordinal. A grep for "strictMode" therefore
    finds the rows that set it and misses the ones that leave it to the
    default. This reads the rows with JrlLoader and the defaults and enum
    names from the live class, so each row says SET or DEFAULT.

    A dotted path ("action.strictMode") walks into a nested object the row
    holds; the next class is the nested object's own "class", else the
    property's "of". A row whose class has no such property is listed as
    skipped, not as an error.

    Rows are read as the server replays them: the rows of one id in a file
    merge in order (AbstractF3FileJournal.mergeFObject), r() removes, and a
    triple-quoted value keeps its text. The same id in another journal of
    the same name, among the journals the path matches, is noted, not
    merged, since the load order is not known here. Short property names
    read as their full names. A row with no "class" (its DAO supplies one) merges into a classed
    row of its id, else it is listed as skipped under any class filter; an
    entry that does not evaluate is reported by line.`,

  requires: [
    'foam.parse.lsp.FoamIndex',
    'foam.parse.lsp.JrlLoader'
  ],

  properties: [
    { name: 'index' },
    {
      name: 'nestedMemo_',
      documentation: 'isNested_ per property: the answer never changes, and a property whose javaInfoType throws then throws once.',
      factory: function() { return new WeakMap(); }
    },
    {
      name: 'root',
      factory: function() {
        var root = globalThis.__foamLSPRoots__ && globalThis.__foamLSPRoots__.project;
        try { return require('fs').realpathSync(root); } catch (e) { return root; }
      }
    }
  ],

  methods: [
    function globToRegExp_(glob) {
      // `**` crosses directories, `*` and `?` stay inside one.
      var re = '';
      for ( var i = 0 ; i < glob.length ; i++ ) {
        var c = glob[i];
        if ( c === '*' && glob[i + 1] === '*' ) {
          i++;
          if ( glob[i + 1] === '/' ) { i++; re += '(?:.*/)?'; } else re += '.*';
        } else if ( c === '*' ) re += '[^/]*';
        else if ( c === '?' ) re += '[^/]';
        else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
      }
      return new RegExp('^' + re + '$');
    },

    function journalFiles_(pattern) {
      /** Absolute paths of the journals the pattern names, sorted. A path
          without a wildcard is taken as given, so a file outside the walked
          tree still answers. */
      var path_ = require('path');
      var rel   = String(pattern).replace(/^\.\//, '');
      if ( ! /[*?]/.test(rel) ) {
        var abs = path_.resolve(this.root, rel);
        return require('fs').existsSync(abs) ? [ abs ] : [];
      }
      var re    = this.globToRegExp_(rel.split(path_.sep).join('/'));
      var root  = this.root;
      var index = this.index || this.FoamIndex.create();
      return index.findWorkspaceJrlFiles_(root).filter(function(f) {
        return re.test(path_.relative(root, f).split(path_.sep).join('/'));
      }).sort();
    },

    function enumName_(prop, raw) {
      /** { name, ordinal } for an enum property's stored or default value,
          or null when the property is not an enum. */
      if ( ! prop || ! prop.of ) return null;
      var ofId = typeof prop.of === 'string' ? prop.of : ( prop.of.id || null );
      var vals = ofId && ( this.index || this.FoamIndex.create() ).getEnumValues(ofId);
      if ( ! vals || ! vals.length ) return null;
      if ( raw && typeof raw === 'object' && raw.name ) raw = raw.name;
      // A journal may write the ordinal as a string ("strictMode": "1"); FOAM adapts it the same way.
      if ( typeof raw === 'string' && /^\d+$/.test(raw) ) raw = Number(raw);
      var hit;
      if ( typeof raw === 'number' ) hit = vals.filter(function(v) { return v.ordinal === raw; })[0];
      else if ( typeof raw === 'string' ) hit = vals.filter(function(v) { return v.name === raw; })[0];
      else if ( raw === undefined || raw === null ) hit = vals[0];   // an unset Enum reads its first value
      return hit ? { name: hit.name, ordinal: hit.ordinal } : { name: String(raw), ordinal: null };
    },

    function defaultOf_(cls, prop) {
      /** The default a row gets when it does not set `prop`. */
      if ( prop.factory || prop.expression ) {
        try {
          var v = cls.create({}, foam.__context__)[prop.name];
          return { raw: v, note: prop.factory ? 'factory' : 'expression' };
        } catch (e) {
          return { raw: undefined, unknown: true, note: ( prop.factory ? 'factory' : 'expression' ) + ', not evaluated' };
        }
      }
      return { raw: prop.value };
    },

    function resolveClass_(id) {
      if ( ! id ) return null;
      try { return foam.lookup(id, true) || null; } catch (e) { return null; }
    },

    function rowValue_(obj, segs) {
      /** One row: { class, skipped? } or { class, value, source, ordinal?, note? }. */
      var cls = this.resolveClass_(obj['class']);
      var out = { class: obj['class'] };
      if ( ! cls ) { out.skipped = 'class not registered'; return out; }
      var cur = obj;
      for ( var i = 0 ; i < segs.length ; i++ ) {
        var seg  = segs[i];
        var prop = cls.getAxiomByName && cls.getAxiomByName(seg);
        if ( ! prop || ! foam.lang.Property.isInstance(prop) ) {
          out.skipped = 'no property ' + segs.slice(0, i + 1).join('.') + ' on ' + cls.id;
          return out;
        }
        var own   = this.own_(cls, cur, seg);
        var isSet = own.set;
        if ( i < segs.length - 1 ) {
          if ( ! isSet || ! own.value || typeof own.value !== 'object' ) {
            out.skipped = segs.slice(0, i + 1).join('.') + ' is not set in the row (its default object is not read)';
            return out;
          }
          cur = own.value;
          var next = this.resolveClass_(cur['class']) || this.ofClass_(prop);
          if ( ! next ) { out.skipped = 'class of ' + segs.slice(0, i + 1).join('.') + ' not registered'; return out; }
          cls = next;
          continue;
        }
        var raw, d = null;
        if ( isSet ) raw = own.value;
        else { d = this.defaultOf_(cls, prop); raw = d.raw; }
        var en = d && d.unknown ? null : this.enumName_(prop, raw);
        out.source  = isSet ? 'SET' : 'DEFAULT';
        out.value   = en ? en.name : ( d && d.unknown ? '(unknown)' : raw );
        if ( en && isSet && ( typeof raw === 'number' || /^\d+$/.test(raw) ) ) out.ordinal = en.ordinal;
        if ( d && d.note ) out.note = d.note;
        out.owner = cls.id;
      }
      return out;
    },

    function own_(cls, obj, name) {
      /** { set, value } for `name` in this one row. "id" and the property
          it aliases (IDAlias, e.g. CSpec's name) are one field. */
      var has = function(k) { return !! obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, k); };
      var ax    = cls && cls.getAxiomByName && cls.getAxiomByName('id');
      var alias = ax && ax.propName;
      var other = alias && name === alias ? 'id' : alias && name === 'id' ? alias : null;
      // The parser sets keys in text order, so of "id" and its alias the later one wins.
      if ( other && has(other) && ( ! has(name) || Object.keys(obj).indexOf(other) > Object.keys(obj).indexOf(name) ) ) {
        return { set: true, value: obj[other] };
      }
      return has(name) ? { set: true, value: obj[name] } : { set: false };
    },

    function idOf_(obj, fileCls) {
      /** { key, label } for the row's id as its class declares it (`ids`),
          or null when the row has none. A row with no class is read with
          `fileCls`, the class of the file's first classed row, as its DAO
          would. A row with no id stays on its own: an id factory (a UUID)
          gives each such row its own id on the server. */
      var cls = obj['class'] ? this.resolveClass_(obj['class']) : fileCls;
      var ax  = cls && cls.getAxiomByName && cls.getAxiomByName('id');
      if ( ax && ax.propNames ) {
        var parts = ax.propNames.map(function(n) {
          if ( obj[n] != null ) return obj[n];
          var p = cls.getAxiomByName(n);
          return p && p.value != null ? p.value : '';
        });
        return { key: JSON.stringify(parts), label: parts.join('-') };
      }
      var own = this.own_(cls, obj, ax && ax.propName ? ax.propName : 'id');
      if ( ! own.set || own.value == null ) return null;
      var v = own.value;
      return { key: JSON.stringify([ v ]), label: typeof v === 'object' ? JSON.stringify(v) : String(v) };
    },

    function isNested_(prop) {
      /** Whether the server merges this property's object (mergeProperty's AbstractFObjectPropertyInfo). */
      if ( ! prop ) return false;
      var memo = this.nestedMemo_;
      if ( memo.has(prop) ) return memo.get(prop);
      var info = null;
      // A Reference to a class this process has not loaded throws from its javaInfoType factory.
      try { info = prop.javaInfoType; } catch (e) { require('../logError').logLspError('journalValues: javaInfoType of ' + prop, e); }
      var nested = info === 'foam.lang.AbstractFObjectPropertyInfo' || foam.lang.FObjectProperty.isInstance(prop);
      memo.set(prop, nested);
      return nested;
    },

    function ofClass_(prop) {
      return prop && this.resolveClass_(typeof prop.of === 'string' ? prop.of : prop.of && prop.of.id);
    },

    function fullNames_(obj, cls) {
      /** The row with each short property name written as the full name, as
          FOAM's JSON parsers read it ({ l, s, t } for a Locale), nested
          objects included. `cls` is the class when the row names none. */
      if ( ! obj || typeof obj !== 'object' || Array.isArray(obj) ) return obj;
      cls = this.resolveClass_(obj['class']) || cls;
      if ( ! cls || ! cls.getAxiomsByClass ) return obj;
      var byShort = Object.create(null);
      cls.getAxiomsByClass(foam.lang.Property).forEach(function(p) { if ( p.shortName ) byShort[p.shortName] = p; });
      var out = {};
      for ( var k in obj ) {
        if ( ! Object.prototype.hasOwnProperty.call(obj, k) ) continue;
        var prop = byShort[k] || ( cls.getAxiomByName && cls.getAxiomByName(k) );
        var v    = obj[k];
        out[byShort[k] ? byShort[k].name : k] = this.isNested_(prop) ? this.fullNames_(v, this.ofClass_(prop)) : v;
      }
      return out;
    },

    function merge_(old, diff, cls) {
      /** mergeFObject on plain rows: each key the later row sets replaces
          the earlier value, and an FObjectProperty both rows set merges the
          same way, at any depth. `cls` is the class when the row names none. */
      var out = Object.assign({}, old);
      cls = this.resolveClass_(diff['class'] || old['class']) || cls;
      for ( var k in diff ) {
        if ( ! Object.prototype.hasOwnProperty.call(diff, k) ) continue;
        var prop = cls && cls.getAxiomByName && cls.getAxiomByName(k);
        var a = out[k], b = diff[k];
        out[k] = this.isNested_(prop) && a && typeof a === 'object' && b && typeof b === 'object' ?
          this.merge_(a, b, this.ofClass_(prop)) : b;
      }
      return out;
    },

    function mergeCalls_(calls) {
      /** One record per surviving id, in first-seen order:
          { obj (merged), id (label), key, parts: [ { obj, line } ] }. */
      var byId = Object.create(null), order = [], anon = 0, fileCls = null;
      for ( var j = 0 ; j < calls.length && ! fileCls ; j++ ) fileCls = this.resolveClass_(calls[j].obj['class']);
      for ( var i = 0 ; i < calls.length ; i++ ) {
        var c  = { op: calls[i].op, obj: this.fullNames_(calls[i].obj, fileCls), line: calls[i].line };
        var id = this.idOf_(c.obj, fileCls);
        if ( c.op === 'r' ) {
          if ( id && byId[id.key] ) { delete byId[id.key]; order.splice(order.indexOf(id.key), 1); }
          continue;
        }
        if ( id && byId[id.key] ) {
          var rec = byId[id.key];
          rec.obj = this.merge_(rec.obj, c.obj, this.resolveClass_(rec.obj['class']) || fileCls);
          rec.parts.push(c);
          continue;
        }
        var key = id ? id.key : '\u0000' + ( anon++ );
        byId[key] = { obj: c.obj, id: id ? id.label : null, key: id ? id.key : null, parts: [ c ] };
        order.push(key);
      }
      return order.map(function(k) { return byId[k]; });
    },

    function setsPath_(obj, segs) {
      /** Whether this one row writes the dotted path itself. */
      for ( var i = 0 ; i < segs.length ; i++ ) {
        var own = this.own_(i === 0 ? this.resolveClass_(obj && obj['class']) : null, obj, segs[i]);
        if ( ! own.set ) return false;
        obj = own.value;
      }
      return true;
    },

    function values(params) {
      /** params: { path (file or glob, workspace-relative), property (dotted), class? }.
          Returns { rows: [...], files: n, unreadable: [ { file, line } ] } with each row
          { file, line (1-based), id, class, source, value, ordinal?, note?, skipped?,
            alsoAt? (other lines of the id in the file), alsoIn? (['file:line'] elsewhere) }. */
      var path_  = require('path');
      var fs_    = require('fs');
      var segs   = String(params.property || '').split('.').filter(Boolean);
      if ( ! segs.length ) throw new Error('provide "property": a name or dotted path');
      if ( ! params.path ) throw new Error('provide "path": a .jrl file or glob relative to the workspace root');
      var files  = this.journalFiles_(params.path);
      var loader = this.JrlLoader.create();
      var want   = params.class ? String(params.class) : null;
      var rows   = [], unreadable = [], byName = Object.create(null);
      for ( var f = 0 ; f < files.length ; f++ ) {
        var rel  = path_.relative(this.root, files[f]);
        var read = loader.readEntries(fs_.readFileSync(files[f], 'utf8'), { keepTriples: true });
        read.failed.forEach(function(l) { unreadable.push({ file: rel, line: l + 1 }); });
        var recs = this.mergeCalls_(read.calls);
        for ( var i = 0 ; i < recs.length ; i++ ) {
          var rec = recs[i], obj = rec.obj, row;
          if ( ! obj['class'] ) row = { class: null, skipped: 'no class in the row (its DAO supplies one)' };
          else if ( want && ! this.classMatches_(obj['class'], want) ) continue;
          else row = this.rowValue_(obj, segs);
          // A SET value points at the row that wrote it last; otherwise the id's first row.
          var at = rec.parts[0];
          if ( row.source === 'SET' ) {
            for ( var p = rec.parts.length - 1 ; p >= 0 ; p-- ) {
              if ( this.setsPath_(rec.parts[p].obj, segs) ) { at = rec.parts[p]; break; }
            }
          }
          row.file = rel;
          row.line = at.line + 1;
          row.id   = rec.id;
          if ( rec.parts.length > 1 ) {
            row.alsoAt = rec.parts.filter(function(x) { return x !== at; }).map(function(x) { return x.line + 1; });
          }
          if ( rec.key != null ) {
            var key = path_.basename(files[f]) + '\u0000' + rec.key;
            ( byName[key] = byName[key] || [] ).push(row);
          }
          rows.push(row);
        }
      }
      for ( var k in byName ) {
        var same = byName[k];
        if ( same.length < 2 ) continue;
        same.forEach(function(r) {
          r.alsoIn = same.filter(function(o) { return o !== r; }).map(function(o) { return o.file + ':' + o.line; });
        });
      }
      return { rows: rows, files: files.length, unreadable: unreadable };
    },

    function classMatches_(rowClass, want) {
      /** A class filter: the id, its short name, or any superclass id. */
      if ( ! rowClass ) return false;
      if ( rowClass === want || rowClass.split('.').pop() === want ) return true;
      var cls = this.resolveClass_(rowClass), target = this.resolveClass_(want);
      // FOAM's A.isSubClass(B) asks whether B is A or below A.
      return !! ( cls && target && target.isSubClass && target.isSubClass(cls) );
    }
  ]
});
