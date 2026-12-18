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
    skipped, not as an error.`,

  requires: [
    'foam.parse.lsp.FoamIndex',
    'foam.parse.lsp.JrlLoader'
  ],

  properties: [
    { name: 'index' },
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
        var isSet = cur && Object.prototype.hasOwnProperty.call(cur, seg);
        if ( i < segs.length - 1 ) {
          if ( ! isSet || ! cur[seg] || typeof cur[seg] !== 'object' ) {
            out.skipped = segs.slice(0, i + 1).join('.') + ' is not set in the row (its default object is not read)';
            return out;
          }
          cur = cur[seg];
          var next = this.resolveClass_(cur['class']) ||
                     this.resolveClass_(typeof prop.of === 'string' ? prop.of : prop.of && prop.of.id);
          if ( ! next ) { out.skipped = 'class of ' + segs.slice(0, i + 1).join('.') + ' not registered'; return out; }
          cls = next;
          continue;
        }
        var raw, d = null;
        if ( isSet ) raw = cur[seg];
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

    function values(params) {
      /** params: { path (file or glob, workspace-relative), property (dotted), class? }.
          Returns { rows: [...], files: n } with each row
          { file, line (1-based), id, class, source, value, ordinal?, note?, skipped? }. */
      var path_  = require('path');
      var fs_    = require('fs');
      var segs   = String(params.property || '').split('.').filter(Boolean);
      if ( ! segs.length ) throw new Error('provide "property": a name or dotted path');
      if ( ! params.path ) throw new Error('provide "path": a .jrl file or glob relative to the workspace root');
      var files  = this.journalFiles_(params.path);
      var loader = this.JrlLoader.create();
      var want   = params.class ? String(params.class) : null;
      var rows   = [];
      for ( var f = 0 ; f < files.length ; f++ ) {
        var entries = loader.loadStringWithLines(fs_.readFileSync(files[f], 'utf8'));
        for ( var i = 0 ; i < entries.length ; i++ ) {
          var obj = entries[i].obj;
          if ( want && ! this.classMatches_(obj['class'], want) ) continue;
          var row = this.rowValue_(obj, segs);
          row.file = path_.relative(this.root, files[f]);
          row.line = entries[i].line + 1;
          row.id   = obj.id != null ? String(obj.id) : null;
          rows.push(row);
        }
      }
      return { rows: rows, files: files.length };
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
