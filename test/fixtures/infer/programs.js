// Random method bodies over the variables a, b and c, each of which holds a t.B, a t.C, a
// t.D or null, and what they hold when the body really runs. Each read is `v?.p<n>`, a name
// of its own. The same seed gives the same programs.

var CLASSES = [ 'B', 'C', 'D' ];
var NAMES   = Array.from({ length: 60 }, function(_, i) { return 'p' + i; });

function random(seed) {
  return function(n) {
    seed = ( seed + 0x6D2B79F5 ) | 0;
    var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ( ( t ^ t >>> 14 ) >>> 0 ) % n;
  };
}

function program(rnd) {
  var reads = 0, depth = 0;
  var name  = function() { return 'abc'[rnd(3)]; };
  var cls   = function() { return 'this.' + CLASSES[rnd(3)]; };
  var value = function() { return rnd(6) ? cls() + '.create()' : rnd(2) ? name() : 'null'; };
  var set   = function() { return `${name()} = ${value()}`; };
  var read  = function(v) { return reads < NAMES.length ? `${v}?.p${reads++};` : ''; };

  function test() {
    switch ( rnd(7) ) {
      case 0: return `${cls()}.isInstance(${name()})`;
      case 1: return `! ${cls()}.isInstance(${name()})`;
      case 2: return `( ${test()} && ${test()} )`;
      case 3: return `( ${test()} || ${test()} )`;
    }
    return 'q()';
  }

  // `jumps`: the jumps allowed here.
  function block(n, jumps) {
    var out = '';
    for ( var i = 1 + rnd(n) ; i > 0 ; i-- ) out += statement(jumps) + ' ';
    return out;
  }

  function statement(jumps) {
    if ( depth > 3 || rnd(10) < 4 ) return rnd(2) ? set() + ';' : read(name());
    depth++;
    var out = compound(jumps);
    depth--;
    return out;
  }

  function compound(jumps) {
    var inLoop = [ 'break', 'continue' ];
    var end    = function() { return rnd(2) ? 'break;' : ''; };
    switch ( rnd(14) ) {
      case 0: case 1: return `if ( ${test()} ) { ${block(3, jumps)} }`;
      case 2:  return `if ( ${test()} ) { ${block(3, jumps)} } else { ${block(3, jumps)} }`;
      case 3:  return `while ( ${test()} && more() ) { ${block(3, inLoop)} }`;
      case 4:  return `for ( ; q() && more() ; ${set()} ) { ${block(3, inLoop)} }`;
      case 5: case 6: return jumps.length ? `if ( ${test()} ) { ${block(2, jumps)} ${jumps[rnd(jumps.length)]}; }` : '';
      case 7: {
        var inCase = Array.from(new Set(jumps.concat('break')));
        return `switch ( one() ) { case 0: ${block(2, inCase)} ${end()} case 1: ${block(2, inCase)} ${end()} ${rnd(2) ? `default: ${block(2, inCase)}` : ''} }`;
      }
      case 8:  return `try { fail(); ${block(2, [])} fail(); } catch ( e ) { ${block(2, [])} } ${rnd(3) ? '' : `finally { ${block(1, [])} }`}`;
      case 9:  return `${test()} && ( ${set()} );`;
      case 10: return `${name()} = ${test()} ? ${value()} : ${value()};`;
      case 11: return `{ let ${name()} = ${cls()}.create(); ${block(2, jumps)} }`;
      case 12: return `[ 1, 2 ].forEach(() => { ${block(2, [])} });`;
    }
    return `[ ${name()} ] = [ ${value()} ];`;
  }

  return `var a = ${cls()}.create(), b = null, c = ${cls()}.create(); ${block(6, [])} ${read('a')} ${read('b')} ${read('c')}`;
}

// Runs `body` `times` times: the name of a read -> the classes seen there.
function seen(body, rnd, times) {
  var out = {}, self = {};
  CLASSES.forEach(function(c) {
    var proto = {};
    NAMES.forEach(function(p) {
      Object.defineProperty(proto, p, { get: function() { ( out[p] = out[p] || new Set() ).add('t.' + c); } });
    });
    self[c] = { create: function() { return Object.create(proto); }, isInstance: function(o) { return !! o && Object.getPrototypeOf(o) === proto; } };
  });
  var f = new Function('q', 'one', 'more', 'fail', body);
  for ( var i = 0 ; i < times ; i++ ) {
    var left = 6;
    try {
      f.call(self, function() { return rnd(2) === 0; }, function() { return rnd(3); }, function() { return left-- > 0; },
        function() { if ( rnd(2) ) throw new Error('thrown'); });
    } catch ( e ) { if ( e.message !== 'thrown' ) throw e; }
  }
  return out;
}

module.exports = { random: random, program: program, seen: seen, NAMES: NAMES, CLASSES: CLASSES };
