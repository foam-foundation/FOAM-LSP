/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Definition, completion (membersOf) and semantic tokens (spans) answer from it.
// bench/java.js judges it against names a compiler resolved.

foam.CLASS({
  package: 'foam.parse.lsp',
  name: 'JavaBinder',

  documentation: `What the name at a position of Java means, in a javaCode template of a
    model or in a hand-written .java file: rows { start, end, symbol: { id, member? },
    sure, why, place }. FOAM members come from the World, everything else from the Java
    text (lib/javaScan.js). Nothing is compiled, and a JDK member is no FOAM answer.`,

  requires: [ 'foam.parse.lsp.World' ],

  constants: {
    // Keys whose value is Java code; the other java* keys hold names and type names.
    CODE_KEY: /^java(?!(Imports|Implements|Type|InfoType|Class|Throws|Extends|Name|Path|Files)$)[A-Z]\w*$/,
    // Names Java resolves by itself, or that foam.lang also has: never a FOAM class unless imported.
    JDK_NAMES: ('String Object Exception RuntimeException Long Integer Boolean Double Float Math System Thread ' +
      'Character Byte Short Number Class Enum Iterable Runnable StringBuilder StringBuffer Throwable Error Override ' +
      'Deprecated SuppressWarnings FunctionalInterface IllegalArgumentException IllegalStateException ' +
      'UnsupportedOperationException NullPointerException InterruptedException CloneNotSupportedException ' +
      'ClassNotFoundException ArithmeticException Comparable AutoCloseable CharSequence Process ProcessBuilder ' +
      'Void Cloneable ' +
      'List Map Date Set HashMap ArrayList LinkedHashMap HashSet Iterator Arrays Collections Calendar Optional UUID ' +
      'Objects LinkedList TreeMap TreeSet Queue Deque ArrayDeque Collection Comparator Locale Random TimeZone ' +
      'Currency Timer Base64 Properties Scanner StringTokenizer NoSuchElementException ' +
      'ConcurrentModificationException').split(' '),
    // What java.lang gives every class with no import.
    JAVA_LANG: new Set(('Appendable AutoCloseable CharSequence Cloneable Comparable Iterable ProcessHandle Readable Runnable ' +
      'Boolean Byte Character Class ClassLoader ClassValue Double Enum Float InheritableThreadLocal Integer Long Math Module ' +
      'ModuleLayer Number Object Package Process ProcessBuilder Record Runtime RuntimePermission ScopedValue Short StackTraceElement ' +
      'StackWalker StrictMath String StringBuffer StringBuilder StringTemplate System Thread ThreadGroup ThreadLocal Throwable Void ' +
      'ArithmeticException ArrayIndexOutOfBoundsException ArrayStoreException ClassCastException ClassNotFoundException ' +
      'CloneNotSupportedException EnumConstantNotPresentException Exception IllegalAccessException IllegalArgumentException ' +
      'IllegalCallerException IllegalMonitorStateException IllegalStateException IllegalThreadStateException ' +
      'IndexOutOfBoundsException InstantiationException InterruptedException LayerInstantiationException MatchException ' +
      'NegativeArraySizeException NoSuchFieldException NoSuchMethodException NullPointerException NumberFormatException ' +
      'ReflectiveOperationException RuntimeException SecurityException SecurityManager StringIndexOutOfBoundsException TypeNotPresentException ' +
      'UnsupportedOperationException WrongThreadException AbstractMethodError AssertionError BootstrapMethodError ClassCircularityError ClassFormatError ' +
      'Error ExceptionInInitializerError IllegalAccessError IncompatibleClassChangeError InstantiationError InternalError ' +
      'LinkageError NoClassDefFoundError NoSuchFieldError NoSuchMethodError OutOfMemoryError StackOverflowError ThreadDeath ' +
      'UnknownError UnsatisfiedLinkError UnsupportedClassVersionError VerifyError VirtualMachineError ' +
      'Deprecated FunctionalInterface Override SafeVarargs SuppressWarnings').split(' ')),
    // Methods a property gets in Java.
    ACCESSOR: /^(get|set|is|has|clear)([A-Z]\w*)$/
  },

  properties: [
    { name: 'index' },
    {
      name: 'world',
      factory: function() { return this.World.create({ index: this.index }); }
    },
    {
      name: 'files_',
      documentation: 'Java file path → { mtime, size, ctx }.',
      factory: function() { return new Map(); }
    },
    { name: 'lines_', documentation: 'The line starts of the last text a place was made in.' },
    {
      name: 'texts_',
      documentation: "World's file entry → its text.",
      factory: function() { return new Map(); }
    },
    {
      name: 'poms_',
      documentation: 'What readPoms_ made of the loaded poms, read again when their count changes.'
    }
  ],

  methods: [
    function at(text, offset, path) {
      /** The row of the name at `offset`, unsure where there is none, or null outside Java. */
      var javaScan = require('../lib/javaScan');
      var ctx = this.ctxAt_(text, offset, path);
      if ( ! ctx ) return null;
      var toks = ctx.u.toks, at = offset - ctx.base, found = -1;
      for ( var i = 0 ; i < toks.length && toks[i].s <= at ; i++ ) {
        if ( at <= toks[i].e && ( javaScan.word(toks[i]) || toks[i].v === '"' ) ) found = i;
      }
      // Every position in Java has a row, so that no rule for JavaScript reads it.
      var none = { sure: false, why: 'no name', place: null };
      if ( found === -1 ) return none;
      if ( toks[found].v === '"' ) {
        var id = this.idInString_(text, ctx.base + toks[found].s + 1, ctx.base + toks[found].e - 1, offset);
        return id ? this.classRow_(ctx, found, id) : none;
      }
      return this.resolve_(ctx, found);
    },

    function unimportedTypes(text, offset, path, owns) {
      /**
       * The short class names in the Java at `offset` that no import, package or class
       * brings in: [ { name, start, end } ]. Empty where that can not be known: `owns(pkg)`
       * says whether the index has all classes of a package imported whole, java.util's too.
       */
      var ctx = this.ctxAt_(text, offset, path);
      if ( ! ctx || ! ctx.wild.every(owns) ) return [];
      // `static java.util.Map.*` brings in the member classes of a class no model or file has.
      if ( ctx.statics.some(function(s) { return s.name === '*' && ( ! this.known_(s.cls) || this.hasUnreadParent_(s.cls, new Set()) ); }, this) ) return [];
      var toks = ctx.u.toks, out = [], params = this.typeParams_(toks);
      ctx.statics.forEach(function(s) { params.add(s.name); });   // `static a.Outer.Inner` names a member class too
      for ( var i = 0 ; i < toks.length ; i++ ) {
        var name = toks[i].v, prev = i ? toks[i - 1].v : '', next = toks[i + 1] ? toks[i + 1].v : '';
        // One capital is a type parameter, X apart.
        if ( ! toks[i].word || ! /^[A-Z]\w/.test(name) || /^(\.|::|@)$/.test(prev) ) continue;
        // `NAME.x` reads a constant; `Name.x` a class, unless a variable has the name.
        var type = prev === 'new' || this.typePosition_(ctx, i) || ( next === '.' || next === '::' ) && /[a-z]/.test(name);
        if ( ! type || this.JAVA_LANG.has(name) || params.has(name) || ctx.one[name] || this.variable_(ctx, i, name) || this.resolvesInside_(ctx, i, name) ) continue;
        var hit = this.resolveName_(ctx, name);
        // JDK_NAMES also has java.util's, which need an import. foam.lang.URL is a kind of
        // property, with no Java class.
        if ( hit && ! hit.jdk && ! this.isPropertyType(hit.id) ) continue;
        out.push({ name: name, start: ctx.base + toks[i].s, end: ctx.base + toks[i].e });
      }
      return out;
    },

    function typeParams_(toks) {
      /** The type parameters the Java declares: `class Pair<Key, Value>`, `static <Item> Item f()`. */
      var out = new Set();
      for ( var i = 0 ; i < toks.length ; i++ ) {
        if ( toks[i].v !== '<' ) continue;
        var ofClass = i > 1 && /^(class|interface|record)$/.test(toks[i - 2].v);
        // At the start of the text, or after an annotation: `@Override <Item> Item f()`.
        var first = i === 0 || i > 1 && toks[i - 2].v === '@';
        if ( ! ofClass && ! first && ! /^(public|protected|private|static|final|abstract|synchronized|default|[{};])$/.test(toks[i - 1].v) ) continue;
        // `<K extends Comparable<K>, V>`: the names straight inside, each after `<` or `,`.
        for ( var depth = 1, j = i + 1 ; j < toks.length && depth > 0 ; j++ ) {
          if ( toks[j].v === '<' ) depth++;
          else if ( /^>+$/.test(toks[j].v) ) depth -= toks[j].v.length;
          else if ( depth === 1 && toks[j].word && ( j === i + 1 || toks[j - 1].v === ',' ) ) out.add(toks[j].v);
        }
      }
      return out;
    },

    function inJavaUtil(name) {
      /** Whether JDK_NAMES has the name for java.util: the rest of it is java.lang's. */
      return this.JDK_NAMES.indexOf(name) !== -1 && ! this.JAVA_LANG.has(name);
    },

    function keptFromJava(id) {
      /** Whether the poms keep the class's file out of the Java build. */
      return this.javaPaths_().jsOnly.has(this.index.getFilePath(id));
    },

    function isPropertyType(id) {
      /** Whether the class is one of foam.lang's property types, which only JavaScript has. */
      var cls = /^foam\.lang\.\w+$/.test(id) && this.index.classExists(id) && this.index.getClass(id);
      return !! cls && foam.lang.Property.isSubClass(cls);
    },

    function resolvesInside_(ctx, i, name) {
      /** Whether the name is a member class of a class around token `i`, or of one that class inherits from. */
      return !! this.memberClass_(this.enclosing_(ctx, i).map(function(t) { return ctx.ids.get(t); }).concat(ctx.self || [], ctx.outers || []), name);
    },

    function memberClass_(ids, name) {
      /** The id of the member class `name` that the classes `ids` have or inherit, or null. */
      var self = this;
      for ( var seen = new Set() ; ids.length ; ) {
        var id = ids.pop();
        if ( seen.has(id) ) continue;
        seen.add(id);
        // The classes in a model's javaCode are known once that is read.
        this.world.modelsOf(id).forEach(function(d) { if ( d.model.javaCode !== undefined ) self.classCode_(id, d); });
        if ( this.known_(id + '.' + name) ) return id + '.' + name;
        // Reading what a class extends asks for names, which a class that imports itself has here again.
        var walking = this.req_.walking;
        // Classes that import each other would be tried in every order: 8 of them take 17 s without a limit.
        if ( walking.has(id) || walking.size > 3 ) continue;
        walking.add(id);
        try { ids = ids.concat(this.supersOf_(id)); } finally { walking.delete(id); }
      }
      return null;
    },

    function hasUnreadParent_(id, seen) {
      /** Whether the class inherits from a class of the JDK or a jar, whose member classes nothing here tells; java.lang's by short name have none to name. */
      if ( seen.has(id) ) return false;
      seen.add(id);
      var self = this, java = this.javaFile_(id);
      var unread = function(t) { return ! t || ! t.id && ! self.JAVA_LANG.has(t.jdk); };
      return !! java && java.type.supers.some(function(r) { return unread(self.typeFromTokens_(java.ctx, r[0], r[1])); }) ||
        this.world.modelsOf(id).some(function(d) {
          return ( d.model.javaSupers || [] ).some(function(n) { return unread(self.typeFromString_(self.modelCtx_(id), n)); });
        }) || this.supersOf_(id).some(function(up) { return self.hasUnreadParent_(up, seen); });
    },

    function ctxAt_(text, offset, path) {
      /** Starts a request: the ctx of the Java that holds `offset`, else null. */
      path = path || '(open file)';
      // Lasts one request: the classes of the text being asked about, and the file paths.
      this.req_ = { open: new Map(), paths: null, names: new Map(), code: new Map(), walking: new Set() };
      if ( ! /\.java$/.test(path) ) return this.blockCtx_(text, offset, path);
      this.world.opened = null;
      if ( ! this.open_ || this.open_.text !== text || this.open_.path !== path ) this.open_ = this.fileCtx_(text, path);
      this.register_(this.open_);
      return this.open_;
    },

    function receiverAt(text, offset, path) {
      /**
       * What stands before the name at `offset`: { dot, type }, `type` null where unknown;
       * with no dot, the type is the class the code stands in. Null outside Java.
       */
      var ctx = this.ctxAt_(text, offset, path);
      if ( ! ctx ) return null;
      var toks = ctx.u.toks, at = offset - ctx.base;
      var i = toks.findIndex(function(t) { return t.word && t.s <= at && at <= t.e; });
      if ( i === -1 ) return { dot: false, type: null };
      if ( i < 2 || toks[i - 1].v !== '.' ) return { dot: false, type: { id: this.thisId_(ctx, i) } };
      var recv = this.exprType_(ctx, i - 2);
      return { dot: true, type: recv && recv.t };
    },

    function membersOf(type) {
      /**
       * The members a value of `type` has in Java, after receiverAt: [ { name, owner, kind,
       * property } ], kind 'method' or 'field'. A property stands for its getter and setter.
       */
      var out = [], seen = new Set(), done = new Set(), self = this;
      if ( ! type || type.jdk || type.arr ) return out;
      var add = function(name, owner, kind, property) {
        var key = kind + ' ' + name;
        if ( seen.has(key) ) return;
        seen.add(key);
        out.push({ name: name, owner: owner, kind: kind, property: property });
      };
      var walk = function(id) {
        if ( done.has(id) ) return;
        done.add(id);
        var java = self.javaFile_(id);
        // Kept out of the Java build, the loaded class and its models are only JavaScript:
        // the .java file says what there is. With neither, list what is asked about.
        var jsOnly = self.jsOnly_(id) && ( java || id !== type.id );
        // With no file at all, what it extends is no Java either.
        if ( jsOnly && ! java ) return;
        var cls = ! jsOnly && self.index.classExists(id) && self.index.getClass(id);
        if ( cls ) {
          // An enum's properties get no PropertyInfo constant.
          var isEnum = foam.lang.AbstractEnum.isSubClass(cls);
          var made = function(type) { return cls.getAxiomsByClass(type).filter(self.generated_); };
          made(foam.lang.Property).forEach(function(a) {
            add(a.name, id, 'method', a);
            if ( ! isEnum ) add(foam.String.constantize(a.name), id, 'field');
          });
          made(foam.lang.Method).forEach(function(a) { add(a.name, id, 'method'); });
          made(foam.lang.Constant).forEach(function(a) { add(a.name, id, 'field'); });
        }
        var models = jsOnly ? [] : self.world.modelsOf(id), filtered = self.madeFromModels_(id);
        models.forEach(function(d) {
          d.model.members.forEach(function(m) {
            if ( filtered && ! self.written_(m) ) return;
            // The loaded member says it: a method or constant for JavaScript only, a property with no Java.
            var axiom = cls && cls.getAxiomByName(m.name);
            if ( axiom && ! m.java && m.kind !== 'values' && ! self.generated_(axiom) ) return;
            if ( m.kind === 'properties' ) add(m.name, id, 'method', { name: m.name });
            else if ( /^(methods|actions|listeners)$/.test(m.kind) ) add(m.name, id, 'method');
            else if ( m.kind === 'constants' || m.kind === 'values' || m.kind === 'messages' ) add(m.name, id, 'field');
          });
          if ( d.model.javaCode === undefined ) return;
          var ctx = self.classCode_(id, d);
          if ( ctx ) self.declsOf_(ctx, null, id, add);
        });
        if ( java ) self.declsOf_(java.ctx, java.type, id, add);
        self.supersOf_(id).forEach(walk);
      };
      walk(type.id);
      // Every Java object has these, whether or not a model writes them.
      [ 'equals', 'hashCode', 'toString' ].forEach(function(name) { add(name, 'java.lang.Object', 'method'); });
      return out;
    },

    function generated_(axiom) {
      /** Whether FOAM writes Java for a member of the loaded class, as the buildJavaClass refinements do. */
      if ( ! axiom.buildJavaClass || ! foam.util.flagFilter([ 'java' ])(axiom) ) return false;
      if ( foam.lang.Property.isInstance(axiom) ) return axiom.generateJava !== false && !! axiom.javaType && !! axiom.javaInfoType;
      if ( foam.lang.Constant.isInstance(axiom) ) return !! axiom.javaType;
      if ( ! foam.lang.Method.isInstance(axiom) ) return true;
      // A stub writes its javaCode only while it is built.
      if ( foam.lang.StubMethod.isInstance(axiom) ) return axiom.javaSupport !== false;
      return axiom.javaSupport !== false && ( foam.lang.internal.InterfaceMethod.isInstance(axiom) || !! axiom.javaCode || !! axiom.abstract );
    },

    function written_(h) {
      /** The same for a member read from a file: an action is never Java, a method only with javaCode or abstract. */
      if ( ! /^(methods|listeners)$/.test(h.kind) ) return h.kind !== 'actions';
      // Every Java object has these, so a typed declaration of one is what Java calls.
      return !! h.java || /^(equals|hashCode|toString)$/.test(h.name) && !! ( h.args || h.javaType || h.typeName );
    },

    function declsOf_(ctx, type, id, add) {
      ctx.u.decls.forEach(function(d) {
        if ( d.cls !== type || d.kind === 'local' || d.kind === 'param' ) return;
        // A constructor is no member.
        if ( ! type || d.name !== type.name ) add(d.name, id, d.kind === 'method' ? 'method' : 'field');
      });
    },

    function spans(text, path) {
      /** [ { start, end, kind } ] of the Java in a model file: keyword, number, string, comment, class, variable or method. */
      var javaScan = require('../lib/javaScan');
      this.ctxAt_(text, -1, path);
      var out = [], self = this;
      this.codeBlocks_().forEach(function(code) {
        try {
          var ctx = self.blockCtx_(text, code.start + 1, path);
          if ( ! ctx ) return;
          javaScan.comments(text.slice(ctx.base, code.end - 1)).forEach(function(c) {
            out.push({ start: ctx.base + c[0], end: ctx.base + c[1], kind: 'comment' });
          });
          ctx.u.toks.forEach(function(t, i) {
            var kind = t.v === '"' ? 'string' : /^\d/.test(t.v) ? 'number' :
              ! t.word ? null : javaScan.reserved(t.v) ? 'keyword' : self.kind_(ctx, i);
            if ( kind ) out.push({ start: ctx.base + t.s, end: ctx.base + t.e, kind: kind });
          });
        } catch ( e ) { require('./logError').logLspError('Java tokens of ' + path, e); }
      });
      return out;
    },

    function codeBlocks_() {
      /** The string and template nodes of the open model file that hold Java. */
      var tree = require('../lib/read/tree'), stack = [ this.last_.root ], blocks = [];
      var isText = function(v) { return v.type === 'TemplateLiteral' || v.type === 'Literal' && typeof v.value === 'string'; };
      while ( stack.length ) {
        var n = stack.pop();
        var made = this.madeJava_(n);
        if ( made ) made.properties.forEach(function(p) { if ( p.type === 'Property' && /^(body|data)$/.test(p.key.name) && isText(p.value) ) blocks.push(p.value); });
        if ( n.type === 'Property' && this.CODE_KEY.test(n.key.name || n.key.value) && isText(n.value) ) blocks.push(n.value);
        else tree.children(n).forEach(function(c) { if ( blocks.indexOf(c) === -1 ) stack.push(c); });
      }
      return blocks;
    },

    function madeJava_(node) {
      /** The object of a `foam.java.X.create({ ... })`, whose body and data are Java, else null. */
      var c = node.type === 'CallExpression' && node.callee, of = c && c.type === 'MemberExpression' && c.object;
      var made = of && c.property.name === 'create' && of.type === 'MemberExpression' && of.object.type === 'MemberExpression' &&
        of.object.object.name === 'foam' && of.object.property.name === 'java' && node.arguments[0];
      return made && made.type === 'ObjectExpression' ? made : null;
    },

    function names(text, path, wanted) {
      /**
       * The rows of the words of the file's Java that are in `wanted` (all when null), for
       * find references. `call` marks a method call, `declaration` the written name,
       * `inside` the { id, member } whose body it is in.
       */
      var out = [], self = this;
      var read = function(ctx) {
        ctx.u.toks.forEach(function(t, i) {
          var word = t.v === '"' ? ctx.text.slice(ctx.base + t.s + 1, ctx.base + t.e - 1) : null;
          if ( word !== null ) {
            if ( word.indexOf('.') === -1 || wanted && ! wanted.has(word.slice(word.lastIndexOf('.') + 1)) || ! self.known_(word) ) return;
            out.push(self.classRow_(ctx, i, word));
            return;
          }
          if ( ! t.word || wanted && ! wanted.has(t.v) ) return;
          var row = self.resolve_(ctx, i);
          if ( ! row ) return;
          row.call = !! ctx.u.toks[i + 1] && ctx.u.toks[i + 1].v === '(';
          row.declaration = ctx.u.decls.some(function(d) { return d.at === i; });
          row.ctx = ctx;
          row.token = i;
          out.push(row);
        });
      };
      if ( /\.java$/.test(path) ) {
        read(this.ctxAt_(text, 0, path));
        return out;
      }
      // Reads the model, and starts the request.
      this.ctxAt_(text, -1, path);
      this.codeBlocks_().forEach(function(code) {
        // A block that holds none of the words is not read.
        var block = text.slice(code.start, code.end);
        if ( wanted && ! Array.from(wanted).some(function(w) { return block.indexOf(w) !== -1; }) ) return;
        try {
          var ctx = self.blockCtx_(text, code.start + 1, path);
          if ( ctx ) read(ctx);
        } catch ( e ) { require('./logError').logLspError('Java names of ' + path, e); }
      });
      return out;
    },

    function kind_(ctx, i) {
      /** What the word at token `i` names, else null. */
      var row = this.resolve_(ctx, i), s = row.symbol;
      var toks = ctx.u.toks, called = toks[i + 1] && toks[i + 1].v === '(';
      // What is called after a dot is a method, whatever its receiver, unless `new` names it.
      var head = i;
      while ( head > 1 && toks[head - 1].v === '.' && toks[head - 2].word ) head -= 2;
      if ( called && i && toks[i - 1].v === '.' && ! ( head && toks[head - 1].v === 'new' ) ) return 'method';
      if ( ! s ) return null;
      if ( s.local ) return 'variable';
      if ( ! s.member ) return row.why === 'JDK' || row.why === 'unknown name' ? null : 'class';
      // A member only the loaded class has is written nowhere.
      var there = row.sure || row.why === 'no written place' || row.why === 'no such member' && s.id;
      return there ? ( called ? 'method' : 'variable' ) : null;
    },

    function idInString_(text, from, to, offset) {
      /** The class whose full id is written around `offset` between `from` and `to`, or null. */
      var start = offset, end = offset;
      while ( start > from && /[\w.$]/.test(text[start - 1]) ) start--;
      while ( end < to && /[\w$]/.test(text[end]) ) end++;
      // The cursor may stand on any word of the id, and the id may go on after it.
      for ( ; ; ) {
        var id = text.slice(start, end);
        if ( id.indexOf('.') !== -1 && this.known_(id) ) return id;
        if ( end >= to || text[end] !== '.' ) return null;
        for ( end++ ; end < to && /[\w$]/.test(text[end]) ; ) end++;
      }
    },

    // ---- where the Java is ------------------------------------------------------------

    function fileCtx_(text, path) {
      var u = require('../lib/javaScan').scan(text), toks = u.toks;
      var ctx = { u: u, base: 0, path: path, text: text, self: null, pkg: '', one: Object.create(null), wild: [], statics: [], params: Object.create(null) };
      for ( var i = 0 ; i < toks.length ; i++ ) {
        var v = toks[i].v;
        if ( ( v !== 'package' && v !== 'import' ) || toks[i].s && ! /(^|\n)[ \t]*$/.test(text.slice(Math.max(0, toks[i].s - 80), toks[i].s)) ) continue;
        var j = i + 1, isStatic = toks[j] && toks[j].v === 'static';
        if ( isStatic ) j++;
        var name = '';
        for ( ; toks[j] && toks[j].v !== ';' ; j++ ) name += toks[j].v;
        if ( v === 'package' ) ctx.pkg = name;
        else this.addImport_(ctx, ( isStatic ? 'static ' : '' ) + name);
        i = j;
      }
      this.nameTypes_(ctx, ctx.pkg);
      return ctx;
    },

    function addImport_(ctx, written) {
      var name = written.replace(/^static\s+/, ''), last = name.slice(name.lastIndexOf('.') + 1);
      if ( written !== name ) ctx.statics.push({ cls: name.slice(0, -last.length - 1), name: last });
      else if ( last === '*' ) ctx.wild.push(name.slice(0, -2));
      else ctx.one[last] = name;
    },

    function nameTypes_(ctx, outer) {
      /** Gives each type of the text an id; `outer` holds the top-level ones. */
      ctx.ids = new Map();
      ctx.u.types.forEach(function(t) {
        var up = t.outer ? ctx.ids.get(t.outer) : outer;
        ctx.ids.set(t, t.name ? ( up ? up + '.' + t.name : t.name ) : up + '$' + t.open);
      });
    },

    function register_(ctx) {
      var open = this.req_.open;
      ctx.u.types.forEach(function(t) { open.set(ctx.ids.get(t), { ctx: ctx, type: t }); });
    },

    function modelCtx_(id) {
      /** What a model's Java sees: its own and its refinements' javaImports, and for a class under `classes:` its outer class's. */
      var self = this, models = this.world.modelsOf(id);
      var inner = models.find(function(d) { return d.model.outer; });
      var ctx = inner ? this.modelCtx_(inner.model.outer) :
        { u: null, pkg: id.slice(0, id.lastIndexOf('.')), one: Object.create(null), wild: [], statics: [], params: Object.create(null), outers: [] };
      if ( inner ) ctx.outers.push(inner.model.outer);
      ctx.self = id;
      // A mixin's axioms are copied into the class, its javaImports among them.
      var seen = new Set([ id ]);
      var add = function(d) {
        ( d.model.javaImports || [] ).forEach(function(j) { self.addImport_(ctx, j); });
        ( d.model.mixins || [] ).forEach(function(m) {
          var mixin = self.world.classId(m);
          if ( ! mixin || seen.has(mixin) ) return;
          seen.add(mixin);
          self.world.modelsOf(mixin).forEach(add);
        });
      };
      models.forEach(add);
      return ctx;
    },

    function blockCtx_(text, offset, path) {
      /** The ctx of the javaCode template or string that holds `offset`, else null. */
      var self = this;
      if ( ! this.last_ || this.last_.text !== text || this.last_.path !== path ) {
        this.last_ = this.world.readText(text);
        this.last_.path = path;
      }
      this.world.opened = this.last_;
      var nodes = require('../lib/read/tree').at(this.last_.root, offset);
      var code = null, k;
      for ( k = nodes.length - 1 ; k > 0 ; k-- ) {
        var n = nodes[k], p = nodes[k - 1];
        if ( p.type !== 'Property' || p.value !== n ) continue;
        var key = p.key.name || p.key.value;
        var made = /^(body|data)$/.test(key) && nodes[k - 3] && this.madeJava_(nodes[k - 3]) === nodes[k - 2];
        if ( ! made && ! this.CODE_KEY.test(key) ) continue;
        if ( n.type === 'TemplateLiteral' || n.type === 'Literal' && typeof n.value === 'string' ) code = n;
        break;
      }
      if ( ! code || offset <= code.start || offset >= code.end ) return null;

      var models = this.last_.models, model = null, depth;
      for ( depth = k - 2 ; depth >= 0 && ! model ; depth-- ) {
        model = models.find(function(m) { return nodes[depth].type === 'ObjectExpression' && m.node.start === nodes[depth].start; }) || null;
      }
      if ( ! model ) return null;
      var holder = nodes[k - 2], id = model.refines || model.id;
      var classBody = holder.start === model.node.start && key === 'javaCode';
      var ctx = this.modelCtx_(id);
      ctx.base = code.start + 1;
      ctx.path = path;
      ctx.text = text;
      ctx.u = require('../lib/javaScan').scan(text.slice(ctx.base, code.end - 1), classBody, true);
      this.nameTypes_(ctx, id);
      this.register_(ctx);
      // The class's other javaCode may declare the types this one names.
      this.world.modelsOf(id).forEach(function(d) { if ( d.model.javaCode !== undefined ) self.classCode_(id, d); });
      if ( ! classBody ) this.params_(ctx, holder, key);
      return ctx;
    },

    function params_(ctx, holder, key) {
      /** The names a javaCode body gets from the method, action or property around it. */
      var decl = require('../lib/read/declarations'), self = this;
      var keys = decl.keys(holder);
      // The body of a foam.java.Method takes its args: as javaCode does.
      if ( key === 'body' ) key = 'javaCode';
      var name = keys.get('name') && decl.str(keys.get('name').value);
      if ( ! name ) return;
      var add = function(param, type, node) {
        var found = node ? ctx.text.slice(node.start, node.end).search(new RegExp('\\b' + param + '\\b')) : -1;
        ctx.params[param] = { type: type, offset: found >= 0 ? node.start + found : -1 };
      };
      if ( key !== 'javaCode' ) {
        // javaPostSet and the rest of the setter's hooks.
        var prop = this.world.declared_(this.world.modelsOf(ctx.self), name)[0];
        var type = prop && function() { return self.memberType_(prop, ctx.self); };
        if ( prop && prop.kind === 'properties' ) [ 'val', 'oldVal' ].forEach(function(p) { add(p, type, null); });
        return;
      }
      var args = keys.get('args'), list = args && this.world.readArgs(args.value);
      if ( ! list || ! list.length ) list = this.inheritedArgs_(ctx.self, name);
      list.forEach(function(a) {
        add(a.name, function() { return self.typeFromString_(a.ctx || ctx, a.type); }, args && args.value);
      });
      if ( ! list.length && keys.get('isAvailable') !== undefined ) add('x', function() { return { id: 'foam.lang.X' }; }, null);
    },

    function inheritedArgs_(id, name) {
      /** The args a method takes from the one it overrides, with the ctx that reads their types. */
      var cls = this.index.classExists(id) && this.index.getClass(id);
      var axiom = cls && cls.getAxiomByName(name);
      if ( axiom && axiom.args && axiom.args.length ) {
        var from = axiom.sourceCls_ && this.modelCtx_(axiom.sourceCls_.id);
        return Array.from(axiom.args).map(function(a) { return { name: a.name, type: a.javaType || a.type, ctx: from }; });
      }
      var seen = new Set(), queue = [ id ];
      while ( queue.length ) {
        var at = queue.shift();
        if ( seen.has(at) ) continue;
        seen.add(at);
        var hit = this.world.declared_(this.world.modelsOf(at), name).find(function(h) { return h.args; });
        if ( hit ) {
          var ctx = this.modelCtx_(at);
          return hit.args.map(function(a) { return { name: a.name, type: a.type, ctx: ctx }; });
        }
        queue.push.apply(queue, this.supersOf_(at));
      }
      var action = axiom && foam.lang.Action.isInstance(axiom);
      return action ? [ { name: 'x', type: 'foam.lang.X' } ] : [];
    },

    // ---- the classes Java can name ----------------------------------------------------

    function known_(id) {
      return !! ( this.req_.open.has(id) || this.world.classId(id) || this.javaFile_(id) );
    },

    function knows(id) {
      /** Whether a model or a .java file declares the class; asked right after at(). */
      return this.known_(id);
    },

    function javaFile_(id) {
      /** { ctx, type } of the hand-written .java file that declares `id`, or a class around it, else null. */
      var open = this.req_.open.get(id);
      if ( open ) return open;
      var seen = this.req_.names;
      if ( seen.has(id) ) return seen.get(id);
      seen.set(id, null);
      var parts = id.split('.'), found = null;
      // a.b.Outer.Inner is in a/b/Outer.java.
      for ( var n = parts.length ; n > 1 && n > parts.length - 3 && ! found ; n-- ) {
        var path = this.javaPath_(parts.slice(0, n));
        var ctx  = path && this.readJava_(path);
        var type = ctx && ctx.u.types.find(function(t) { return ctx.ids.get(t) === id; });
        if ( type ) found = { ctx: ctx, type: type };
      }
      seen.set(id, found);
      return found;
    },

    function paths_() {
      if ( ! this.req_.paths ) this.req_.paths = this.javaPaths_();
      return this.req_.paths;
    },

    function jsOnly_(id) {
      /** Every model of the class is in a file its pom keeps out of the Java build. */
      var models = this.world.modelsOf(id), jsOnly = this.paths_().jsOnly;
      return models.length > 0 && models.every(function(d) { return jsOnly.has(d.file.path); });
    },

    function inJava_(id) {
      /** Whether the Java compiler has a class of this id. */
      return this.known_(id) && ( !! this.javaFile_(id) || ! this.jsOnly_(id) );
    },

    function javaPath_(parts) {
      /** The file that the package and name in `parts` stand for: from the poms' javaFiles, else beside them. */
      var path_ = require('path'), fs_ = require('fs');
      var paths = this.paths_();
      var tail = path_.sep + parts.join(path_.sep) + '.java';
      var listed = ( paths.byName.get(parts[parts.length - 1]) || [] ).find(function(p) { return p.endsWith(tail); });
      if ( listed ) return listed;
      var root = paths.roots.find(function(r) { return fs_.existsSync(r + tail); });
      return root ? root + tail : null;
    },

    function javaPaths_() {
      /** { byName, jsOnly } of the poms, and the source folders the classes of this request stand in. */
      var path_ = require('path'), roots = new Set();
      var count = ( foam.poms || [] ).length;
      if ( ! this.poms_ || this.poms_.count !== count ) this.poms_ = Object.assign({ count: count }, this.readPoms_());
      // The source folders: where the files of loaded classes stand, less their package.
      var add = function(file, id) {
        var tail = path_.sep + id.split('.').join(path_.sep) + '.js';
        if ( file && file.endsWith(tail) ) roots.add(file.slice(0, -tail.length));
      };
      add(this.index.getFilePath('foam.lang.FObject'), 'foam.lang.FObject');
      var last = this.world.opened;
      if ( last && last.models[0] ) add(last.path, last.models[0].id);
      return { byName: this.poms_.byName, roots: Array.from(roots), jsOnly: this.poms_.jsOnly };
    },

    function readPoms_() {
      /**
       * { byName: simple name → .java paths, jsOnly: .js paths } from the poms alone,
       * so the first answer reads no file it does not need.
       */
      var path_ = require('path'), byName = new Map();
      var jsOnly = new Set(), java = new Set();
      ( foam.poms || [] ).forEach(function(pom) {
        ( pom.files || [] ).forEach(function(f) {
          if ( ! f || ! f.name ) return;
          var file = path_.resolve(pom.location || '', f.name + '.js');
          // No flags builds both.
          if ( ! f.flags || String(f.flags).split(/[|&,]/).indexOf('java') !== -1 ) java.add(file);
          else jsOnly.add(file);
        });
        ( pom.javaFiles || [] ).forEach(function(f) {
          if ( ! f || ! f.name ) return;
          var file = path_.resolve(pom.location || '', f.name + '.java');
          var name = path_.basename(file, '.java');
          if ( ! byName.has(name) ) byName.set(name, []);
          byName.get(name).push(file);
        });
      });
      java.forEach(function(f) { jsOnly.delete(f); });
      return { byName: byName, jsOnly: jsOnly };
    },

    function readJava_(path) {
      var fs_ = require('fs'), stat;
      var open = this.world.openText_(path), hit = this.files_.get(path);
      if ( open !== undefined ) {
        if ( ! hit || hit.ctx.text !== open ) this.files_.set(path, hit = { ctx: this.fileCtx_(open, path) });
        return hit.ctx;
      }
      try { stat = fs_.statSync(path); } catch ( e ) { return null; }
      if ( ! hit || hit.mtime !== stat.mtimeMs || hit.size !== stat.size ) {
        var text = require('../lib/files').readText(path);
        if ( text === null ) return null;
        hit = { mtime: stat.mtimeMs, size: stat.size, ctx: this.fileCtx_(text, path) };
        this.files_.set(path, hit);
      }
      return hit.ctx;
    },

    function resolveName_(ctx, name) {
      /** The class a simple name stands for: { id }, { jdk: name } or null. */
      if ( ctx.u ) {
        var local = ctx.u.types.find(function(t) { return t.name === name; });
        if ( local ) return { id: ctx.ids.get(local) };
      }
      var full = ctx.one[name];
      if ( full ) return this.resolveFull_(full);
      // `static a.Fix.Teams`: a member class, unless Fix has only a field or a method of the name.
      var single = this.memberClass_(ctx.statics.filter(function(s) { return s.name === name; }).map(function(s) { return s.cls; }), name);
      if ( single ) return { id: single };
      var around = ( ctx.self ? [ ctx.self ] : [] ).concat(ctx.outers || []);
      for ( var i = 0 ; i < around.length ; i++ ) {
        if ( this.known_(around[i] + '.' + name) ) return { id: around[i] + '.' + name };
      }
      var jdk = this.JDK_NAMES.indexOf(name) !== -1;
      // foam.lang.String and its like are property classes with no Java of their own.
      var from = ( ctx.pkg ? [ ctx.pkg ] : [] ).concat(ctx.wild)
        .filter(function(p) { return ! ( jdk && p === 'foam.lang' ); });
      var ids = from.map(function(p) { return p + '.' + name; });
      var lang = 'foam.lang.' + name, self = this;
      var found = ids.find(function(id) { return self.inJava_(id); });
      if ( found ) return { id: found };
      // `static a.Fix.*` brings in the member classes of Fix, the ones it inherits too.
      // Those the class itself inherits come before them; memberClass_ starts at the end.
      var stars = ctx.statics.filter(function(s) { return s.name === '*'; }).map(function(s) { return s.cls; });
      var own = ctx.self ? around.slice().reverse() : ctx.u ? ctx.u.types.map(function(t) { return ctx.ids.get(t); }) : [];
      found = stars.length && ! this.JAVA_LANG.has(name) && this.memberClass_(stars.concat(own), name);
      if ( found ) return { id: found };
      if ( jdk ) return { jdk: name };
      if ( this.inJava_(lang) ) return { id: lang };
      // Java has none: the JavaScript class of the name is all there is to open.
      found = ids.concat(lang).find(function(id) { return self.known_(id); });
      return found ? { id: found } : null;
    },

    function resolveFull_(full) {
      if ( /^(javax?|jakarta|jdk|sun|com\.sun)\./.test(full) ) return { jdk: full };
      return this.known_(full) ? { id: full } : null;
    },

    function resolveDotted_(ctx, name) {
      /** 'a.b.C' in full, or Outer.Inner from a name the text can write. */
      var direct = this.resolveFull_(name);
      if ( direct ) return direct;
      var dot = name.indexOf('.'), head = this.resolveName_(ctx, name.slice(0, dot));
      return head && head.id && this.known_(head.id + name.slice(dot)) ? { id: head.id + name.slice(dot) } : null;
    },

    function typeFromString_(ctx, written) {
      /** { id, arr, builder } or { jdk, arr } for a type as written, else null. */
      if ( ! written || typeof written !== 'string' ) return null;
      var arr = 0;
      var name = written.replace(/<.*>/, '').replace(/\[\]|\.\.\./g, function() { arr++; return ''; }).trim();
      if ( name === 'Context' || name === 'X' ) name = ctx.one[name] || 'foam.lang.X';
      if ( name === 'DAO' && ! ctx.one.DAO ) name = 'foam.dao.DAO';
      if ( /^(int|long|boolean|double|float|char|byte|short|void)$/.test(name) ) return { jdk: name, arr: arr };
      var builder = /\.Builder$/.test(name);
      if ( builder ) name = name.slice(0, -8);
      var found = name.indexOf('.') === -1 ? this.resolveName_(ctx, name) : this.resolveDotted_(ctx, name);
      return found && Object.assign({ arr: arr, builder: builder }, found);
    },

    function typeFromTokens_(ctx, from, to) {
      var toks = ctx.u.toks, written = '';
      for ( var i = from ; i <= to ; i++ ) written += toks[i].v;
      return this.typeFromString_(ctx, written);
    },

    // ---- members ----------------------------------------------------------------------

    function supersOf_(id) {
      /** The ids a class takes members from, superclass first. */
      var self = this, out = [];
      var java = this.javaFile_(id);
      if ( java ) java.type.supers.forEach(function(r) {
        var t = self.typeFromTokens_(java.ctx, r[0], r[1]);
        if ( t && t.id && t.id !== id ) out.push(t.id);
      });
      var models = java && this.jsOnly_(id) ? [] : this.world.modelsOf(id), extended = false, type = '';
      models.forEach(function(d) {
        var m = d.model;
        if ( m.extends ) extended = true;
        if ( ! m.refines ) type = m.type;
        var listed = ( m.extends ? [ m.extends ] : [] ).concat(m.implements || [], m.mixins || []);
        listed.forEach(function(n) {
          var to = self.world.classId(n) || self.world.classId('foam.lang.' + n);
          if ( to && to !== id ) out.push(to);
        });
        // javaExtends: and javaImplements: are written as Java writes them, short names of javaImports: too.
        ( m.javaSupers || [] ).forEach(function(n) {
          var t = self.typeFromString_(self.modelCtx_(id), n);
          if ( t && t.id && t.id !== id ) out.push(t.id);
        });
      });
      // A class made by code has no model in a file: the registry says what it extends.
      var cls = ! java && ! models.length && this.index.classExists(id) && this.index.getClass(id);
      if ( cls && cls.model_ && ! foam.lang.InterfaceModel.isInstance(cls.model_) && ! foam.lang.AbstractEnum.isSubClass(cls) ) {
        [ cls.model_.extends || 'FObject' ].concat(( cls.model_.implements || [] ).map(function(i) { return i.path || i; })).forEach(function(n) {
          var to = self.world.classId(n) || self.world.classId('foam.lang.' + n);
          if ( to && to !== id ) out.push(to);
        });
      }
      // What FOAM's generated class gets without writing it.
      if ( models.length && ! extended && id !== 'foam.lang.FObject' && type !== 'INTERFACE' ) {
        if ( type === 'ENUM' || type === 'FSM' ) out.push('foam.lang.AbstractEnum', 'foam.lang.FEnum');
        else out.push('foam.lang.FObject');
      }
      return out;
    },

    function lookup_(id, name, call, argc, seen) {
      /** The member `name` of a class or of what it extends: { id, name, place, type() }, or null. */
      if ( seen.has(id) ) return null;
      seen.add(id);
      // Beside a .java file, a model kept out of the Java build is only the class's JavaScript.
      var hit = this.jsOnly_(id) ?
        this.javaMember_(id, name, call, argc) || this.modelMember_(id, name, call, argc) :
        this.modelMember_(id, name, call, argc) || this.javaMember_(id, name, call, argc);
      var supers = hit ? [] : this.supersOf_(id);
      for ( var i = 0 ; i < supers.length && ! hit ; i++ ) hit = this.lookup_(supers[i], name, call, argc, seen);
      return hit;
    },

    function modelMember_(id, name, call, argc) {
      var self = this, models = this.world.modelsOf(id);
      if ( ! models.length ) return null;
      var direct = this.world.declared_(models, name);
      var made_ = call && this.madeFromModels_(id);
      var found = direct.find(function(h) {
        if ( made_ && ! self.written_(h) ) return false;
        return call ? /^(methods|actions|listeners)$/.test(h.kind) : ! /^(methods|requires|imports)$/.test(h.kind);
      });
      if ( found ) {
        var named = this.modelHit_(id, found);
        // FOO_BAR is the PropertyInfo of fooBar, not its value.
        if ( found.kind === 'properties' && found.name !== name ) named.type = function() { return { id: 'foam.lang.PropertyInfo' }; };
        return named;
      }
      // A forwarded method no line names is found where the interface declares it.
      var made = call && this.madeMethod_(id, name);
      if ( made ) return made;
      var accessor = call && this.ACCESSOR.exec(name);
      var field = ! call && /_$/.test(name) && name.slice(0, -1);
      if ( accessor || field ) {
        var names = field ? [ field ] : [ accessor[2].charAt(0).toLowerCase() + accessor[2].slice(1), accessor[2] ];
        for ( var i = 0 ; i < names.length ; i++ ) {
          var prop = this.world.declared_(models, names[i]).find(function(h) { return h.kind === 'properties' || h.kind === 'imports'; });
          if ( prop ) {
            var hit = this.modelHit_(id, prop);
            if ( accessor && accessor[1] === 'set' ) hit.type = function() { return { id: id, self: true }; };
            else if ( accessor && accessor[1] !== 'get' ) hit.type = function() { return { jdk: 'boolean' }; };
            return hit;
          }
        }
      }
      // Members written in the class's own javaCode.
      for ( var m = 0 ; m < models.length ; m++ ) {
        if ( models[m].model.javaCode === undefined ) continue;
        var ctx = this.classCode_(id, models[m]);
        var inBody = ctx && this.declIn_(ctx, null, name, call, argc);
        if ( inBody ) return inBody;
      }
      return null;
    },

    function madeFromModels_(id) {
      /** Whether the class has Java that a method's declaration tells about: not an interface, whose methods need say nothing. */
      return ( ! this.jsOnly_(id) || !! this.javaFile_(id) ) &&
        ! this.world.modelsOf(id).some(function(d) { return d.model.type === 'INTERFACE'; });
    },

    function madeMethod_(id, name) {
      /** A method the class has that only forwards: names, at that name. */
      var cls = this.index.classExists(id) && this.index.getClass(id);
      var axiom = cls && Object.prototype.hasOwnProperty.call(cls.axiomMap_, name) && cls.axiomMap_[name];
      if ( ! axiom || ! foam.lang.Method.isInstance(axiom) || axiom.sourceCls_ && axiom.sourceCls_.id !== id ) return null;
      var self = this, place = this.namedPlace_(id, name);
      return place && {
        id: id, name: name, place: place,
        type: function() { return self.typeFromString_(self.modelCtx_(id), axiom.javaType || axiom.type); }
      };
    },

    function namedPlace_(id, name) {
      var model = this.world.modelsOf(id).find(function(d) { return ! d.model.refines; });
      var text = model && this.textOf_(model.file);
      var at = text ? text.indexOf("'" + name + "'") : -1;
      return at < 0 ? null : this.place_(model.file.path, text, at + 1, name.length);
    },

    function textOf_(file) {
      if ( file.text !== undefined ) return file.text;
      // The World makes a new entry for a changed file, so an entry's text holds.
      var text = this.texts_.get(file);
      if ( text !== undefined ) return text;
      text = require('../lib/files').readText(file.path);
      if ( text === null ) return null;
      // A few hundred classes are asked for again and again.
      if ( this.texts_.size >= 200 ) this.texts_.delete(this.texts_.keys().next().value);
      this.texts_.set(file, text);
      return text;
    },

    function classCode_(id, d) {
      /** The ctx of a model's class-level javaCode. */
      var key = id + ' ' + d.file.path + ' ' + d.model.javaCode, done = this.req_.code.get(key);
      if ( done !== undefined ) return done;
      var path = d.file.path, text = this.textOf_(d.file);
      if ( text === null ) return null;
      var start = d.model.javaCode + 1, quote = text[d.model.javaCode], end = start;
      while ( end < text.length && text[end] !== quote ) end += text[end] === '\\' ? 2 : 1;
      var ctx = this.modelCtx_(id);
      ctx.base = start;
      ctx.path = path;
      ctx.text = text;
      ctx.u = require('../lib/javaScan').scan(text.slice(start, end), true, true);
      this.nameTypes_(ctx, id);
      this.register_(ctx);
      this.req_.code.set(key, ctx);
      return ctx;
    },

    function javaMember_(id, name, call, argc) {
      var java = this.javaFile_(id);
      return java ? this.declIn_(java.ctx, java.type, name, call, argc) : null;
    },

    function declIn_(ctx, type, name, call, argc) {
      /** The member `name` that this Java text declares in `type` (null: the top of a class body). */
      var self = this;
      var found = ctx.u.decls.filter(function(d) {
        return d.name === name && d.cls === type && ( call ? d.kind === 'method' : d.kind === 'field' || d.kind === 'const' );
      });
      // Overloads: the one that takes as many arguments as the call gives.
      var d = found.find(function(f) { return f.args === argc; }) || found[0];
      if ( d ) return {
        id: type ? ctx.ids.get(type) : ctx.self, name: name, place: this.declPlace_(ctx, d.at),
        type: function() { return d.kind === 'const' ? { id: ctx.ids.get(type) } : self.declType_(ctx, d); }
      };
      var inner = ! call && ctx.u.types.find(function(t) { return t.name === name && t.outer === type; });
      return inner ? { isClass: ctx.ids.get(inner) } : null;
    },

    function modelHit_(id, h) {
      var self = this;
      return {
        id: id, name: h.name,
        place: { path: h.file.path, line: h.line, character: h.column, length: h.name.length },
        type: function() { return self.memberType_(h, id); }
      };
    },

    function memberType_(h, id) {
      /** The Java type of what a model member holds or returns. */
      var cls = this.index.classExists(id) && this.index.getClass(id);
      var axiom = cls && cls.getAxiomByName(h.name);
      var owner = axiom && axiom.sourceCls_ && axiom.sourceCls_.id || id;
      var ctx = this.modelCtx_(owner);
      if ( h.kind === 'values' ) return { id: id };
      if ( h.kind === 'imports' ) return this.typeFromString_(ctx, h.typeName) || ( /DAO$/.test(h.name) ? { id: 'foam.dao.DAO' } : null );
      var written = axiom && typeof axiom.javaType === 'string' && axiom.javaType || h.javaType;
      if ( h.kind !== 'properties' ) {
        return this.typeFromString_(ctx, written || axiom && typeof axiom.type === 'string' && axiom.type || h.typeName);
      }
      var of = axiom && axiom.of || h.of;
      of = of && ( typeof of === 'string' ? of : of.id );
      var kind = axiom && axiom.cls_ ? axiom.cls_.id : h.propClass || '';
      if ( /Reference$/.test(kind) ) return { jdk: 'Object' };
      if ( /DAOProperty$/.test(kind) ) return { id: 'foam.dao.DAO' };
      var typed = of && this.typeFromString_(ctx, /Array$/.test(kind) ? of + '[]' : of);
      // FObject is the default `of`: it says less than a type: or the property class does.
      var byClass = of !== 'foam.lang.FObject' && typed;
      return byClass || this.typeFromString_(ctx, written) || typed || ( written ? null : { jdk: 'Object' } );
    },

    function declType_(ctx, d) {
      /** The type of a declared name: as written, else that of what `var` is given. */
      if ( d.type ) return this.typeFromTokens_(ctx, d.type[0], d.type[1]);
      if ( ! d.init || d.resolving ) return null;
      d.resolving = true;
      var toks = ctx.u.toks, a = d.init[0], b = d.init[1], out = null;
      if ( toks[a].v === '(' && toks[ctx.u.match[a] + 1] && toks[ctx.u.match[a] + 1].v !== '.' && ctx.u.match[a] < b ) {
        out = this.typeFromTokens_(ctx, a + 1, ctx.u.match[a] - 1);
      } else {
        var e = this.exprType_(ctx, b);
        // Only a single primary: `a + b.c` has no type of its last part.
        if ( e && e.start === a ) out = e.t;
      }
      if ( out && d.element ) out = out.arr ? Object.assign({}, out, { arr: out.arr - 1 }) : null;
      d.resolving = false;
      return out;
    },

    function member_(type, name, call, argc) {
      /** What `name` means on a value of `type`: { id, name, place, type() }, { isClass }, or { why }. */
      var self = this;
      if ( type.jdk ) return { why: 'JDK member' };
      if ( type.arr ) return { why: 'array member' };
      var id = type.id;
      var as = function(t) { return function() { return t; }; };
      if ( type.builder ) {
        if ( name === 'build' ) return { isClass: id, type: as({ id: id }) };
        var set = this.lookup_(id, name, true, argc, new Set());
        if ( set && /^set/.test(name) ) set.type = as(type);
        // A setter no file writes still returns the builder.
        return set || { why: 'no such member', type: /^set/.test(name) ? as(type) : null };
      }
      var hit = this.lookup_(id, name, call, argc, new Set()) || this.liveMember_(id, name, call);
      if ( hit && /^(f|deep)[cC]lone$/.test(name) ) hit.type = as({ id: id });
      if ( hit ) return hit;
      if ( ! this.known_(id) ) return { why: 'class not found' };
      return { why: 'no such member', id: id };
    },

    // ---- what an expression is --------------------------------------------------------

    function liveMember_(id, name, call) {
      /**
       * A member only the loaded class has, as one of a class that proxy: made, with a type to
       * go on from but no written place.
       */
      var cls = this.index.classExists(id) && this.index.getClass(id);
      if ( ! cls ) return null;
      var accessor = call && this.ACCESSOR.exec(name);
      var names = accessor ? [ accessor[2].charAt(0).toLowerCase() + accessor[2].slice(1), accessor[2] ] : [ name ];
      var axiom = null;
      for ( var i = 0 ; i < names.length && ! axiom ; i++ ) axiom = cls.getAxiomByName(names[i]);
      var kind = axiom && ( foam.lang.Property.isInstance(axiom) ? 'properties' : foam.lang.Method.isInstance(axiom) && 'methods' );
      if ( ! kind ) return null;
      if ( kind === 'properties' && accessor && accessor[1] !== 'get' ) return null;
      var self = this;
      return { id: id, name: axiom.name, place: null, type: function() { return self.memberType_({ name: axiom.name, kind: kind }, id); } };
    },

    function thisId_(ctx, i) {
      var inner = this.enclosing_(ctx, i)[0];
      return inner ? ctx.ids.get(inner) : ctx.self;
    },

    function enclosing_(ctx, i) {
      /** The types of the text around token `i`, the innermost first. */
      return ctx.u.types.filter(function(t) { return t.open < i && i < t.close; }).reverse();
    },

    function local_(ctx, i, name) {
      /** The variable or parameter of this name that token `i` reads. */
      var best = null;
      ctx.u.decls.forEach(function(d) {
        if ( d.name === name && ( d.kind === 'local' || d.kind === 'param' ) && d.from <= i && i <= d.to && ( ! best || d.at > best.at ) ) best = d;
      });
      return best;
    },

    function variable_(ctx, i, name) {
      /**
       * The variable, parameter or field that the unqualified name at token `i` reads,
       * the nearest first: { symbol, place, type() }, or null.
       */
      var self = this;
      var d = this.local_(ctx, i, name);
      if ( d ) return { symbol: { id: this.thisId_(ctx, i), local: name }, place: this.declPlace_(ctx, d.at), type: function() { return self.declType_(ctx, d); } };
      var p = ctx.params[name];
      if ( p ) return { symbol: { id: ctx.self, local: name }, place: p.offset < 0 ? null : this.place_(ctx.path, ctx.text, p.offset, name.length), type: p.type || function() { return null; } };
      var ids = this.enclosing_(ctx, i).map(function(t) { return ctx.ids.get(t); });
      if ( ctx.self ) ids.push(ctx.self);
      for ( var k = 0 ; k < ids.length ; k++ ) {
        var hit = this.lookup_(ids[k], name, false, -1, new Set());
        if ( hit && ! hit.isClass ) return { symbol: { id: hit.id, member: hit.name }, place: hit.place, type: hit.type };
      }
      return this.static_(ctx, name, false, -1);
    },

    function static_(ctx, name, call, argc) {
      /** The member that an `import static` brings in under this name. */
      for ( var i = 0 ; i < ctx.statics.length ; i++ ) {
        var s = ctx.statics[i];
        if ( s.name !== '*' && s.name !== name || ! this.known_(s.cls) ) continue;
        var hit = this.lookup_(s.cls, name, call, argc, new Set());
        if ( hit && ! hit.isClass ) return { symbol: { id: hit.id, member: hit.name }, place: hit.place, type: hit.type };
      }
      return null;
    },

    function ownMethod_(ctx, i, name, argc) {
      /** A method called with no receiver. */
      var ids = this.enclosing_(ctx, i).map(function(t) { return ctx.ids.get(t); });
      if ( ctx.self ) ids.push(ctx.self);
      for ( var k = 0 ; k < ids.length ; k++ ) {
        var hit = this.lookup_(ids[k], name, true, argc, new Set()) || this.liveMember_(ids[k], name, true);
        // A function only JavaScript has gives way to the static import Java calls.
        var brought = hit && ! hit.place && this.static_(ctx, name, true, argc);
        if ( hit ) return brought || { symbol: { id: hit.id, member: hit.name }, place: hit.place, type: hit.type };
      }
      return this.static_(ctx, name, true, argc);
    },

    function exprType_(ctx, j) {
      /** { t: type, start: its first token } of the primary expression that ends at token `j`, or null. */
      var toks = ctx.u.toks, match = ctx.u.match, self = this;
      var javaScan = require('../lib/javaScan');
      if ( j < 0 ) return null;
      var v = toks[j].v;
      var as = function(t, start) { return t ? { t: t, start: start } : null; };
      if ( v === '"' ) return as({ jdk: 'String' }, j);
      if ( v === ']' ) {
        var a = this.exprType_(ctx, match[j] - 1);
        return a && a.t.arr ? as(Object.assign({}, a.t, { arr: a.t.arr - 1 }), a.start) : null;
      }
      if ( v === '}' ) {
        // new Type(...) { ... }
        var call = match[j] - 1;
        return toks[call] && toks[call].v === ')' ? this.exprType_(ctx, call) : null;
      }
      if ( v === ')' ) {
        var o = match[j], p = o - 1;
        if ( o < 0 ) return null;
        if ( toks[p] && toks[p].v === '>' ) {
          var angle = javaScan.angleOpen(toks, p);
          if ( angle >= 0 ) p = angle - 1;
        }
        if ( toks[p] && javaScan.word(toks[p]) ) {
          var head = p;
          while ( head >= 2 && toks[head - 1].v === '.' && javaScan.word(toks[head - 2]) ) head -= 2;
          if ( head && toks[head - 1].v === 'new' ) return as(this.typeFromTokens_(ctx, head, p), head - 1);
          var argc = this.argCount_(ctx, o);
          if ( p >= 2 && toks[p - 1].v === '.' ) {
            var r = this.exprType_(ctx, p - 2);
            var m = r && this.member_(r.t, toks[p].v, true, argc);
            return m && m.type ? as(m.type(), r.start) : null;
          }
          var own = this.ownMethod_(ctx, p, toks[p].v, argc);
          return own ? as(own.type(), p) : null;
        }
        // ((Type) x) is a cast, else what is inside.
        if ( toks[o + 1] && toks[o + 1].v === '(' && match[o + 1] + 1 < j ) {
          return as(this.typeFromTokens_(ctx, o + 2, match[o + 1] - 1), o);
        }
        var inner = this.exprType_(ctx, j - 1);
        return inner && as(inner.t, o);
      }
      if ( v === 'this' ) {
        // Outer.this
        if ( j >= 2 && toks[j - 1].v === '.' ) return as(this.resolveName_(ctx, toks[j - 2].v), j - 2);
        return as({ id: this.thisId_(ctx, j) }, j);
      }
      if ( v === 'super' ) return as(this.superType_(ctx, j), j);
      if ( ! javaScan.word(toks[j]) && v !== 'class' ) return null;
      if ( j >= 2 && toks[j - 1].v === '.' ) {
        var whole = this.packageClass_(ctx, j);
        if ( whole && whole.end === j ) return as({ id: whole.id }, whole.start);
        var recv = this.exprType_(ctx, j - 2);
        if ( ! recv ) return null;
        if ( v === 'class' ) return as({ jdk: 'Class' }, recv.start);
        var hit = this.member_(recv.t, v, false, -1);
        if ( hit.isClass ) return as({ id: hit.isClass }, recv.start);
        if ( hit.type ) return as(hit.type(), recv.start);
        return recv.t.id && this.known_(recv.t.id + '.' + v) ? as({ id: recv.t.id + '.' + v }, recv.start) : null;
      }
      var found = this.variable_(ctx, j, v);
      if ( found ) return as(found.type(), j);
      var named = this.resolveName_(ctx, v);
      return as(named, j);
    },

    function superType_(ctx, i) {
      var inner = this.enclosing_(ctx, i)[0];
      var up = this.supersOf_(inner ? ctx.ids.get(inner) : ctx.self)[0];
      return up ? { id: up } : null;
    },

    function argCount_(ctx, open) {
      var toks = ctx.u.toks, close = ctx.u.match[open];
      var count = close > open + 1 ? 1 : 0;
      for ( var i = open + 1 ; i < close ; i++ ) {
        var v = toks[i].v;
        if ( v === '(' || v === '[' || v === '{' ) i = ctx.u.match[i];
        else if ( v === ',' ) count++;
      }
      return count;
    },

    function packageClass_(ctx, j) {
      /**
       * The class that the dotted name around token `j` writes in full, when its first
       * word is no variable: { id, start, end }, or null.
       */
      var toks = ctx.u.toks, javaScan = require('../lib/javaScan');
      var start = j;
      while ( start >= 2 && toks[start - 1].v === '.' && javaScan.word(toks[start - 2]) ) start -= 2;
      if ( ! /^[a-z]/.test(toks[start].v) || this.variable_(ctx, start, toks[start].v) ) return null;
      var name = toks[start].v;
      for ( var end = start + 2 ; toks[end] && toks[end - 1].v === '.' && javaScan.word(toks[end]) ; end += 2 ) {
        name += '.' + toks[end].v;
        if ( this.known_(name) ) return { id: name, start: start, end: end };
      }
      return null;
    },

    // ---- the answer -------------------------------------------------------------------

    function place_(path, text, offset, length) {
      // Splitting all that stands before each place takes the most of a large file.
      if ( ! this.lines_ || this.lines_.text !== text ) {
        var starts = [ 0 ];
        for ( var i = text.indexOf('\n') ; i !== -1 ; i = text.indexOf('\n', i + 1) ) starts.push(i + 1);
        this.lines_ = { text: text, starts: starts };
      }
      var lines = this.lines_.starts, lo = 0, hi = lines.length - 1;
      while ( lo < hi ) {
        var mid = ( lo + hi + 1 ) >> 1;
        if ( lines[mid] <= offset ) lo = mid; else hi = mid - 1;
      }
      return { path: path, line: lo, character: offset - lines[lo], length: length };
    },

    function declPlace_(ctx, token) {
      var t = ctx.u.toks[token];
      return this.place_(ctx.path, ctx.text, ctx.base + t.s, t.v.length);
    },

    function classPlace_(id) {
      var models = this.world.modelsOf(id);
      // A relationship's class is written only as refinements of it.
      var model = models.find(function(d) { return ! d.model.refines; }) || models[0];
      var java = this.javaFile_(id);
      if ( model && ! ( java && this.jsOnly_(id) ) ) return { path: model.file.path, line: model.model.line, character: 0, length: 0 };
      return java ? this.declPlace_(java.ctx, java.type.at >= 0 ? java.type.at : java.type.open) : null;
    },

    function row_(ctx, i, symbol, place, why) {
      var t = ctx.u.toks[i];
      return { start: ctx.base + t.s, end: ctx.base + t.e, symbol: symbol, sure: ! why, why: why, place: place };
    },

    function classRow_(ctx, i, id) {
      var place = this.classPlace_(id);
      return this.row_(ctx, i, { id: id }, place, place ? undefined : 'no written place');
    },

    function typeRow_(ctx, i, type) {
      var name = ctx.u.toks[i].v;
      if ( ! type ) return this.row_(ctx, i, { id: name }, null, 'unknown name');
      if ( type.jdk ) return this.row_(ctx, i, { id: type.jdk }, null, 'JDK');
      return this.classRow_(ctx, i, type.id);
    },

    function typePosition_(ctx, i) {
      var toks = ctx.u.toks, next = toks[i + 1], prev = toks[i - 1];
      if ( next && require('../lib/javaScan').word(next) && next.v !== 'instanceof' ) return true;
      if ( prev && prev.v === 'instanceof' ) return true;
      // (Type) value
      var after = toks[i + 2];
      if ( prev && next && after && prev.v === '(' && next.v === ')' && ( after.word && after.v !== 'instanceof' || after.v === '(' ) ) {
        return ! ( toks[i - 2] && toks[i - 2].word );
      }
      return ctx.u.decls.some(function(d) { return d.type && d.type[0] <= i && i <= d.type[1]; });
    },

    function answer_(ctx, i, found, name) {
      /** The row for what variable_, member_ or ownMethod_ found. */
      if ( found.isClass ) return this.classRow_(ctx, i, found.isClass);
      if ( found.why ) return this.row_(ctx, i, found.id ? { id: found.id, member: name } : { member: name }, null, found.why);
      var symbol = found.symbol || { id: found.id, member: found.name };
      var row = this.row_(ctx, i, symbol, found.place, found.place ? undefined : 'no written place');
      row.type = found.type;
      return row;
    },

    function resolve_(ctx, i) {
      var toks = ctx.u.toks, name = toks[i].v;
      var next = toks[i + 1] ? toks[i + 1].v : '';
      var prev = toks[i - 1] ? toks[i - 1].v : '';

      var declared = ctx.u.decls.find(function(d) { return d.at === i; });
      if ( declared ) {
        var cls = declared.cls ? ctx.ids.get(declared.cls) : ctx.self;
        var local = declared.kind === 'local' || declared.kind === 'param';
        var row = this.row_(ctx, i, local ? { id: cls, local: name } : { id: cls, member: name }, this.declPlace_(ctx, i));
        if ( declared.kind !== 'method' ) row.type = this.declType_.bind(this, ctx, declared);
        return row;
      }
      var own = ctx.u.types.find(function(t) { return t.at === i; });
      if ( own ) return this.row_(ctx, i, { id: ctx.ids.get(own) }, this.declPlace_(ctx, i));

      if ( prev === 'new' ) {
        var end = require('../lib/javaScan').chainEnd(toks, i);
        if ( end === i ) return this.typeRow_(ctx, i, this.resolveName_(ctx, name));
      }

      // Any word of a class name written in full means that class.
      var whole = this.packageClass_(ctx, i);
      if ( whole && i <= whole.end ) return this.classRow_(ctx, i, whole.id);

      // Where only a type can stand, a variable or constant of the name is not meant.
      if ( prev !== '.' && this.typePosition_(ctx, i) ) return this.typeRow_(ctx, i, this.resolveName_(ctx, name));

      if ( prev === '.' || prev === '::' ) {
        var recv = this.exprType_(ctx, i - 2);
        var called = next === '(' || prev === '::';
        if ( ! recv ) return this.row_(ctx, i, { member: name }, null, 'receiver unknown');
        if ( toks[i - 2].v !== ')' && name === 'Builder' && recv.t.id ) return this.classRow_(ctx, i, recv.t.id);
        var hit = this.member_(recv.t, name, called, next === '(' ? this.argCount_(ctx, i + 1) : -1);
        if ( hit.why && recv.t.id && this.known_(recv.t.id + '.' + name) ) return this.classRow_(ctx, i, recv.t.id + '.' + name);
        return this.answer_(ctx, i, hit, name);
      }

      if ( next === '(' ) {
        var method = this.ownMethod_(ctx, i, name, this.argCount_(ctx, i + 1));
        if ( method ) return this.answer_(ctx, i, method, name);
        // A constructor has no return type, so no declaration was read for it.
        var thisId = this.thisId_(ctx, i);
        if ( thisId && thisId.slice(thisId.lastIndexOf('.') + 1) === name ) return this.classRow_(ctx, i, thisId);
        // A type written around the call may take the method from a class nothing here declares.
        var self = this, unread = this.enclosing_(ctx, i).some(function(t) {
          return t.supers.some(function(r) { var up = self.typeFromTokens_(ctx, r[0], r[1]); return ! up || ! up.id; });
        });
        var none = this.row_(ctx, i, { id: thisId, member: name }, null, 'no such member');
        none.unread = unread;
        return none;
      }
      var variable = this.variable_(ctx, i, name);
      if ( variable ) return this.answer_(ctx, i, variable, name);
      return this.typeRow_(ctx, i, this.resolveName_(ctx, name));
    }
  ]
});
