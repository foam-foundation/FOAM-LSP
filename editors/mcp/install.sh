#!/usr/bin/env bash
# Register the FOAM LSP MCP server with one or more MCP-speaking coding
# agents. The server (server.js, zero-dependency Node) is agent-agnostic;
# only the config file each agent reads differs.
#
# Usage:
#   ./install.sh                 # detect installed agents and prompt
#   ./install.sh claude          # Claude Code        -> <root>/.mcp.json
#   ./install.sh codex           # OpenAI Codex CLI   -> <root>/.codex/config.toml
#   ./install.sh gemini          # Gemini CLI         -> <root>/.gemini/settings.json
#   ./install.sh cursor          # Cursor             -> <root>/.cursor/mcp.json
#   ./install.sh pi              # Pi coding agent    -> <root>/.pi/mcp.json
#   ./install.sh all             # every detected agent
#   ./install.sh claude codex    # any combination
#   ./install.sh --dry <agent>   # print what would be written, no write
#   ./install.sh --skill claude  # also copy the daily-use guide to .claude/skills/
#
# Example, from the project root:
#   ~/.foam/lsp/editors/mcp/install.sh --skill claude
#
# All configs are project-scoped so the FOAM_PROJECT_ROOT env the server
# needs is correct per checkout.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
SERVER_JS="$SCRIPT_DIR/server.js"
SERVER_NAME="foam-lsp"

# --- sanity checks --------------------------------------------------------

if ! command -v node &>/dev/null; then
  echo "ERROR: node is not installed. Install Node.js first." >&2
  exit 1
fi

if [ ! -f "$SERVER_JS" ]; then
  echo "ERROR: MCP server not found at $SERVER_JS" >&2
  exit 1
fi

# --- locate project root -------------------------------------------------
#
# ./build.sh lsp-install runs this from the project root, so $PWD is the
# project unless FOAM_PROJECT_ROOT says otherwise.

PROJECT_ROOT="${FOAM_PROJECT_ROOT:-$PWD}"

if [ ! -f "$PROJECT_ROOT/pom.js" ]; then
  echo "ERROR: $PROJECT_ROOT/pom.js not found — not a FOAM project root." >&2
  echo "       Set FOAM_PROJECT_ROOT explicitly and retry." >&2
  exit 1
fi

DRY=0
SKILL=0
SKILL_SRC="$SCRIPT_DIR/SKILL.md"

# The daily-use guide: copied only with --skill, never over a file that differs.
claude_skill() {
  local dest="$PROJECT_ROOT/.claude/skills/foam-lsp/SKILL.md"
  if [ "$SKILL" != 1 ]; then
    echo "    Guide for the agent (which tool answers what): add it with $SCRIPT_DIR/install.sh --skill claude"
  elif [ -e "$dest" ]; then
    if cmp -s "$SKILL_SRC" "$dest"; then echo "    $dest is up to date"
    else echo "    kept $dest (it differs from $SKILL_SRC)"; fi
  elif [ "$DRY" = 1 ]; then
    echo "--- Dry run — would copy $SKILL_SRC to $dest ---"
  else
    local text
    text="$(cat "$SKILL_SRC")" && write_whole "$dest" "$text"
  fi
}

guide_line() {
  echo "    Guide for the agent: add to $1 the line \"Before searching FOAM code, read $SKILL_SRC\""
}

# Writes a copy beside the file, then moves it there: a write that stops half way leaves
# the old file. cp first, for its mode; a link keeps pointing at the file it names.
write_whole() {
  local to="$1" tmp
  if [ -L "$to" ]; then
    to="$(node -p 'try { fs.realpathSync(process.argv[1]) } catch (e) { path.resolve(path.dirname(process.argv[1]), fs.readlinkSync(process.argv[1])) }' "$to")" || return 1
  fi
  tmp="$to.foam-lsp.$$"
  if [ -e "$to" ] && [ ! -w "$to" ]; then echo "ERROR: cannot write $to" >&2; return 1; fi
  if mkdir -p "$(dirname "$to")" && { [ ! -e "$to" ] || cp -p "$to" "$tmp"; } && printf '%s\n' "$2" > "$tmp" && mv "$tmp" "$to"; then
    echo "OK — wrote $1"
    return 0
  fi
  rm -f "$tmp"
  echo "ERROR: left $to as it is: the write failed" >&2
  return 1
}

# --- writers ---------------------------------------------------------------
#
# merge_mcp_json FILE — merge mcpServers.foam-lsp into a JSON file whose
# top-level mcpServers object follows the Claude Code shape. Used verbatim
# by Claude Code (.mcp.json), Pi (.pi/mcp.json), Cursor (.cursor/mcp.json),
# and Gemini CLI (.gemini/settings.json — same key inside its settings).

merge_mcp_json() {
  local file="$1"
  local out
  out="$(
    node -e '
      const fs = require("fs");
      const p      = process.argv[1];
      const server = process.argv[2];
      const root   = process.argv[3];
      const name   = process.argv[4];
      const entry    = { command: "node", args: [server], env: { FOAM_PROJECT_ROOT: root } };
      const isObject = v => !! v && typeof v === "object" && ! Array.isArray(v);
      let cfg = {};
      // A file that cannot be rewritten whole is left alone: it holds other servers and settings.
      if ( fs.existsSync(p) ) {
        try {
          const text = fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "");
          if ( text.trim() ) cfg = JSON.parse(text);
          if ( ! isObject(cfg) || ( cfg.mcpServers && ! isObject(cfg.mcpServers) ) ) throw new Error("not an object with an mcpServers object");
        } catch (e) {
          console.error("ERROR: left " + p + " as it is" + ( e.code ? ": " : " (comments and trailing commas cannot be kept): " ) + e.message);
          console.error("       Add this under \"mcpServers\" by hand:" + JSON.stringify({ [name]: entry }, null, 2).slice(1, -2));
          process.exit(1);
        }
      }
      if ( ! cfg.mcpServers ) cfg.mcpServers = {};
      const old = cfg.mcpServers[name];
      // Its other settings stay, such as a timeout or FOAM3_ROOT; those of a server at a url do not fit.
      cfg.mcpServers[name] = isObject(old) && ! old.url && ! old.httpUrl ? { ...old, ...entry, env: { ...old.env, ...entry.env } } : entry;
      process.stdout.write(JSON.stringify(cfg, null, 2) + "\n");
    ' "$file" "$SERVER_JS" "$PROJECT_ROOT" "$SERVER_NAME"
  )" || return 1
  if [ "$DRY" = 1 ]; then
    echo "--- Dry run — would write to $file ---"
    echo "$out"
    return 0
  fi
  write_whole "$file" "$out"
}

# merge_codex_toml FILE — replace-or-append the [mcp_servers.foam-lsp]
# block in a Codex config.toml, preserving everything else as plain text
# (no TOML parser needed for blocks keyed by their own headers).

merge_codex_toml() {
  local file="$1"
  local out
  out="$(
    node -e '
      const fs = require("fs");
      const p      = process.argv[1];
      const server = process.argv[2];
      const root   = process.argv[3];
      const name   = process.argv[4];
      let text = "";
      if ( fs.existsSync(p) ) text = fs.readFileSync(p, "utf8").replace(/^\uFEFF/, "");
      const block =
        "[mcp_servers." + name + "]\n" +
        "command = \"node\"\n" +
        "args = [" + JSON.stringify(server) + "]\n" +
        "\n" +
        "[mcp_servers." + name + ".env]\n" +
        "FOAM_PROJECT_ROOT = " + JSON.stringify(root) + "\n";
      // Drop any existing [mcp_servers.<name>] / [mcp_servers.<name>.env]
      // blocks: the header line plus every following line that is not a
      // new [table] header (a bare [^\[]* would stop at the [ inside an
      // args = ["..."] value and leave half the old block behind).
      const re = new RegExp(
        "^\\[mcp_servers\\.[\"\\x27]?" + name + "[\"\\x27]?(\\.env)?\\][^\\n]*\\n?(?:(?![ \\t]*\\[)[^\\n]*\\n?)*", "gm");
      // Comment lines stay; a comment after a value would go with its line, so that file is refused.
      let lost = false, dropped = [];
      text = text.replace(re, old => old.split("\n").filter(line => {
        if ( /^\s*#/.test(line) ) return true;
        if ( ( line.match(/"(?:\\.|[^"\\])*"|\x27[^\x27]*\x27|#/g) || [] ).includes("#") ) lost = true;
        // An inline env: its pairs by themselves, as the new env table can hold them.
        if ( /^\s*["\x27]?env["\x27]?\s*=\s*\{.*\}\s*$/.test(line) ) {
          const pairs = line.match(/(?:[\w-]+|"[^"]*"|\x27[^\x27]*\x27)\s*=\s*(?:"(?:\\.|[^"\\])*"|\x27[^\x27]*\x27)/g) || [];
          // One with more than strings in it is named whole, below.
          if ( /^[^{]*\{[\s,]*\}\s*$/.test(pairs.reduce((rest, pair) => rest.replace(pair, () => ""), line)) ) {
            dropped.push(...pairs.filter(pair => ! /^["\x27]?FOAM_PROJECT_ROOT["\x27\s=]/.test(pair)));
            return false;
          }
        }
        const key = /^\s*((?:[\w-]+|"[^"]*"|\x27[^\x27]*\x27)(?:\s*\.\s*(?:[\w-]+|"[^"]*"|\x27[^\x27]*\x27))*)\s*=/.exec(line);
        if ( key && ! [ "command", "args", "FOAM_PROJECT_ROOT", "env.FOAM_PROJECT_ROOT" ].includes(key[1].replace(/["\x27\s]/g, "")) ) dropped.push(line.trim());
        return false;
      }).map(line => line + "\n").join(""));
      // Appending beside another spelling of the same entry would define it twice.
      const other = /^\s*(\[\s*["\x27]?mcp_servers["\x27]?\s*\.\s*["\x27]?foam-lsp["\x27]?\s*(\.\s*env\s*)?\]|(["\x27]?mcp_servers["\x27]?\s*\.\s*)?["\x27]?foam-lsp["\x27]?\s*(\.[^\n=,]*)?=|["\x27]?mcp_servers["\x27]?\s*=)/m;
      if ( lost || other.test(text) ) {
        console.error("ERROR: left " + p + " as it is: " + ( lost ? "a comment in the " + name + " tables would be lost" : name + " or mcp_servers is written in a form this script does not rewrite" ));
        console.error("       Set this by hand:\n" + block);
        process.exit(1);
      }
      if ( dropped.length ) console.error("    note: these settings of the old " + name + " tables are not in the new ones; add back what you need:\n      " + dropped.join("\n      "));
      text = text.replace(/\n{3,}/g, "\n\n");
      if ( text && ! text.endsWith("\n\n") ) text += text.endsWith("\n") ? "\n" : "\n\n";
      process.stdout.write(text + block);
    ' "$file" "$SERVER_JS" "$PROJECT_ROOT" "$SERVER_NAME"
  )" || return 1
  if [ "$DRY" = 1 ]; then
    echo "--- Dry run — would write to $file ---"
    echo "$out"
    return 0
  fi
  write_whole "$file" "$out"
}

# --- agents ----------------------------------------------------------------

install_claude() {
  echo "==> Claude Code"
  if ! command -v claude &>/dev/null; then
    echo "    note: 'claude' CLI not found in PATH — writing config anyway."
  fi
  merge_mcp_json "$PROJECT_ROOT/.mcp.json" || return 1
  echo "    Restart Claude Code (or run /mcp) and approve the project .mcp.json."
  claude_skill
}

install_codex() {
  echo "==> OpenAI Codex CLI"
  if ! command -v codex &>/dev/null; then
    echo "    note: 'codex' CLI not found in PATH — writing config anyway."
  fi
  merge_codex_toml "$PROJECT_ROOT/.codex/config.toml" || return 1
  echo "    Project-scoped .codex/config.toml applies in trusted projects;"
  echo "    for the global config use: codex mcp add $SERVER_NAME \\"
  echo "      --env FOAM_PROJECT_ROOT=$PROJECT_ROOT -- node $SERVER_JS"
  guide_line AGENTS.md
}

install_gemini() {
  echo "==> Gemini CLI"
  if ! command -v gemini &>/dev/null; then
    echo "    note: 'gemini' CLI not found in PATH — writing config anyway."
  fi
  merge_mcp_json "$PROJECT_ROOT/.gemini/settings.json" || return 1
  guide_line GEMINI.md
}

install_cursor() {
  echo "==> Cursor"
  merge_mcp_json "$PROJECT_ROOT/.cursor/mcp.json" || return 1
  guide_line AGENTS.md
}

install_pi() {
  echo "==> Pi coding agent"
  if ! command -v pi &>/dev/null; then
    echo "    note: 'pi' CLI not found in PATH — writing config anyway."
  fi
  merge_mcp_json "$PROJECT_ROOT/.pi/mcp.json" || return 1
  guide_line AGENTS.md
}

AGENTS="claude codex gemini cursor pi"

detect_agents() {
  local found=()
  command -v claude &>/dev/null && found+=("claude")
  command -v codex  &>/dev/null && found+=("codex")
  command -v gemini &>/dev/null && found+=("gemini")
  command -v cursor &>/dev/null && found+=("cursor")
  command -v pi     &>/dev/null && found+=("pi")
  echo "${found[@]:-}"
}

install_agent() {
  case "$1" in
    claude|claude-code|claude_code) install_claude ;;
    codex)                          install_codex ;;
    gemini)                         install_gemini ;;
    cursor)                         install_cursor ;;
    pi)                             install_pi ;;
    *)
      echo "Unknown agent: $1" >&2
      echo "Available: $AGENTS" >&2
      return 1
      ;;
  esac
}

# One agent whose config is refused does not keep the others from theirs.
FAILED=""
install_agents() {
  local ag
  for ag in "$@"; do install_agent "$ag" || FAILED="$FAILED $ag"; echo ""; done
}

print_tools() {
  echo ""
  echo "  Available tools:"
  node -e 'require(process.argv[1]).toolSchemas().forEach(function(t) { console.log("    " + t.name); })' "$SERVER_JS"
  echo ""
  echo "  First tool call waits 10-30 s while the models load; then fast."
}

# --- main -------------------------------------------------------------------

ARGS=()
for a in "$@"; do
  case "$a" in
    --dry)        DRY=1 ;;
    --skill)      SKILL=1 ;;
    --help|-h)    sed -n '2,22p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *)            ARGS+=("$a") ;;
  esac
done

echo "==> FOAM LSP MCP — project root: $PROJECT_ROOT"
echo ""

if [ "${#ARGS[@]}" -eq 0 ]; then
  detected="$(detect_agents)"
  if [ -z "$detected" ]; then
    echo "No supported agents detected in PATH."
    echo "Supported: $AGENTS"
    echo "Run with an explicit agent: $0 claude"
    exit 1
  fi
  echo "Detected agents: $detected"
  read -rp "Install for which agent? (name, 'all', or 'q'): " choice
  case "$choice" in
    q|Q) exit 0 ;;
    a|all|A) install_agents $detected ;;
    *) install_agents "$choice" ;;
  esac
elif [ "${ARGS[0]}" = "all" ]; then
  detected="$(detect_agents)"
  if [ -z "$detected" ]; then
    echo "No supported agents detected in PATH. Supported: $AGENTS"
    exit 1
  fi
  install_agents $detected
else
  install_agents "${ARGS[@]}"
fi

if [ -n "$FAILED" ]; then
  echo "ERROR: not installed for:$FAILED" >&2
  exit 1
fi
print_tools
