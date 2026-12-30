/**
 * Canonical list of foam-lint check names — the single registration point.
 * LintHandler's ALL_CHECKS constant and the MCP foam_lint schema (enum +
 * description) both derive from this module, so adding a check here
 * registers it on every surface at once instead of requiring manual syncs.
 */
// Run by default.
//
// The one list of foam-lint check names: LintHandler.ALL_CHECKS and the MCP foam_lint
// schema both read it, so a new check shows on every surface. The default checks run when
// none is named. The opt-in ones run only when named, so adding one does not change what
// an existing CI run reports.

var DEFAULT = [
  'pom-membership',
  'rule-group',
  'strategy-ref'
];
// Run only when named (--checks typing): typing reports a style most
// workspaces have not adopted, and journal-rows would turn existing CI red on
// journals no one has looked at yet.
//   typing        TypingChecker's rules over the project's model files
//   journal-rows  JrlHandler's journal diagnostics: rows FOAM's reader cannot
//                 use, unknown classes, unknown keys
//   java-names    JavaBlockValidator.buildErrors: Java that javac refuses. A run
//                 over given paths includes it, see PATHS
var OPT_IN = [
  'typing',
  'journal-rows',
  'java-names'
];
// Added to the default checks when a run names its files (--diff, scope 'paths'):
// whoever wrote those files learns in seconds what a build would refuse.
var PATHS = [ 'java-names' ];

module.exports = DEFAULT.concat(OPT_IN);
module.exports.DEFAULT = DEFAULT;
module.exports.OPT_IN  = OPT_IN;
module.exports.PATHS   = PATHS;
