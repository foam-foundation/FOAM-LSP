/**
 * @license
 * Copyright 2026 The FOAM Authors. All Rights Reserved.
 * http://www.apache.org/licenses/LICENSE-2.0
 */

// Preloaded (--require) into the test run's processes by test/run.js.
if ( process.env.FOAM_LSP_TEST_TEXTS ) {
  require('../lib/textStore').attach(process.env.FOAM_LSP_TEST_TEXTS).serve();
}
