/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

foam.CLASS({
  package: 'foam.parse.lsp.test',
  name: 'FoamClassGrammarTest',
  extends: 'foam.core.test.JSTest',

  methods: [
    async function runTest(x) {
      var index = foam.parse.lsp.FoamIndex.create();
      var grammar = foam.parse.lsp.FoamClassGrammar.create({ index: index });

      await this.testParseValidClass(x, grammar);
      await this.testParseError(x, grammar);
    },

    async function testParseValidClass(x, grammar) {
      var input = "foam.CLASS({\n  package: 'test.lsp',\n  name: 'ValidModel'\n})";
      var str = input + String.fromCharCode(26);
      var ps = foam.parse.StringPStream.create({ str: str });
      var result = grammar.parse(ps);

      x.test(result != null, 'Should parse a valid foam.CLASS definition');
    },

    async function testParseError(x, grammar) {
      var input = "foam.CLASS({\n  package: 'test',\n  name: ";
      var maxPos = 0;
      var apply = function(p, g) {
        maxPos = Math.max(maxPos, this.pos);
        return p.parse(this, g);
      };
      var str = input + String.fromCharCode(26);
      var ps = foam.parse.StringPStream.create({ str: str, apply: apply });
      grammar.parse(ps);

      x.test(maxPos > 0, 'Should track parse progress before error');
      x.test(maxPos >= input.indexOf('name:'), 'Error position should be at or after name:');
    }
  ]
});
