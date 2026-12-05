#!/bin/sh
# Which logbook board does this repo's work belong on?
#
#   sh board.sh [--mcp claude|codex[:<server name>] | --server <url>] [--dir <path>]
#
# Reads, in order: the LOGBOOK_BOARD environment variable, then the `board` in
# .logbook/logbook.json at the git root of --dir (default: the current
# directory; a worktree reads its own checkout). Prints key=value lines, one per
# line, and exits 0 whatever it finds (2 only for bad arguments):
#
#   board=<slug>          empty when nothing applies: use the connection's default
#   source=env|file|default
#   reason=<why>          only with source=default: not-a-repo, no-file,
#                         no-json-tool, invalid-file, unsupported-version,
#                         no-board, bad-board, no-server, bad-server,
#                         server-mismatch
#   file=<path>           when .logbook/logbook.json exists
#   file_board=<slug>     the file's board, when it has a valid one
#   file_server=<origin>  the file's server, reduced to its origin
#   connected_server=<origin>  the connected server, when known
#   server_check=match|mismatch|invalid|unverified   whenever the file's server is read
#   warning=<text>        zero or more
#
# The connected server comes from --server, or from --mcp, which reads the URL
# out of `claude mcp get <name>` / `codex mcp get <name>` (name: logbook unless
# given) and prints only its origin. Those commands print the API key (claude
# always; codex with --json), so an agent should never run them itself: --mcp
# keeps everything but the URL line inside this script.
#
# The file follows the .logbook/logbook.json v1 contract that Flight Deck's
# reader and writer implement too: read only at the git top; exactly one
# top-level "version" key, the JSON integer 1 (not 1.0, 1e0, "1"); no trailing
# commas; "board" lowercased, then ^[a-z0-9][a-z0-9-]{0,63}$
# (LOGBOOK_BOARD too); "server" required, http(s)://host[:port][/path] with the
# scheme, a port in 1-65535, no user, query, fragment or control characters, at
# most 2048 characters. A UTF-8 byte order mark makes the file invalid. Servers
# are compared by scheme, host (one leading "www." dropped) and effective port
# (443/80 when omitted); a path is ignored.
#
# If the connected server can't be found (no --mcp/--server, or a connector with
# no URL), the file's board is still used, as server_check=unverified with a
# warning, since an agent can't always see its connection's URL.
#
# The file is read with plutil (macOS), then python3, then jq: no new
# dependencies. LOGBOOK_JSON_TOOL=jq|plutil|python3 forces one (for tests).

# Never trace: a URL can carry a key, and xtrace would print it.
set +x
LC_ALL=C
export LC_ALL

usage() {
  echo "usage: sh board.sh [--mcp claude|codex[:<name>] | --server <url>] [--dir <path>]" >&2
  exit 2
}

server_arg=""
mcp_arg=""
dir="."
while [ $# -gt 0 ]; do
  case "$1" in
    --server) [ $# -ge 2 ] || usage; server_arg=$2; shift 2 ;;
    --server=*) server_arg=${1#--server=}; shift ;;
    --mcp) [ $# -ge 2 ] || usage; mcp_arg=$2; shift 2 ;;
    --mcp=*) mcp_arg=${1#--mcp=}; shift ;;
    --dir) [ $# -ge 2 ] || usage; dir=$2; shift 2 ;;
    --dir=*) dir=${1#--dir=}; shift ;;
    *) usage ;;
  esac
done
[ -n "$server_arg" ] && [ -n "$mcp_arg" ] && usage
mcp_cli=${mcp_arg%%:*}
mcp_name=${mcp_arg#*:}
[ "$mcp_name" = "$mcp_arg" ] && mcp_name=logbook
case "$mcp_cli" in "" | claude | codex) ;; *) usage ;; esac
[ -n "$mcp_arg" ] && [ -z "$mcp_name" ] && usage

out() { printf '%s=%s\n' "$1" "$2"; }

lower() { printf '%s' "$1" | tr '[:upper:]' '[:lower:]'; }

# A board slug as the server makes them ("personal", "personal-2"), already
# lowercased by the caller. Anything else is refused rather than passed to a tool.
valid_slug() {
  case "$1" in
    "" | [!a-z0-9]* | *[!a-z0-9-]*) return 1 ;;
  esac
  [ ${#1} -le 64 ]
}

# Prints scheme://host[:port] of a strict http(s) URL, lowercased, with the
# default port and a leading www. dropped. Fails on anything else: a user part,
# a query, a fragment, spaces or control characters, over 2048 characters.
origin_of() {
  [ ${#1} -le 2048 ] || return 1
  u=$(lower "$1")
  case "$u" in
    *[!a-z0-9.:/%~+_-]*) return 1 ;;
  esac
  printf '%s\n' "$u" | grep -Eq '^https?://[a-z0-9.-]+(:[0-9]{1,5})?(/[a-z0-9.:/%~+_-]*)?$' || return 1
  port=$(printf '%s\n' "$u" | sed -n -E 's#^https?://[^/:]*:([0-9]+).*$#\1#p')
  if [ -n "$port" ]; then
    port=$(printf '%s' "$port" | sed -E 's/^0+([0-9])/\1/')
    [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || return 1
  fi
  printf '%s\n' "$u" | sed -E \
    -e 's#^(https?://[^/]*).*$#\1#' \
    -e 's#:0+([0-9])#:\1#' \
    -e 's#^(https://[^/]*):443$#\1#' \
    -e 's#^(http://[^/]*):80$#\1#' \
    -e 's#://www\.#://#'
}

# The connected server's URL, read from the CLI's MCP config. Only the URL line
# leaves the pipe; the headers (the key) never reach a variable or the output.
mcp_url() {
  command -v "$mcp_cli" >/dev/null 2>&1 || return 1
  case "$mcp_cli" in
    claude) claude mcp get "$mcp_name" 2>/dev/null | sed -n 's/^ *URL: *//p' | head -n 1 ;;
    codex) codex mcp get "$mcp_name" 2>/dev/null | sed -n 's/^ *url: *//p' | head -n 1 ;;
  esac
}

# Prints three lines (version, board, server); a field that is absent or of the
# wrong type prints empty. Returns 1 when the file is not a JSON object, 3 when
# no reader is available.
read_fields() {
  f=$1
  # No byte order mark (jq would take one; plutil and python3 would not).
  [ "$(head -c 3 "$f" | od -An -tx1 | tr -d ' \n')" = efbbbf ] && return 1
  # The structure as written, the same way for every reader: no trailing
  # comma anywhere (plutil would take one), and exactly one top-level
  # "version" key (an escaped "version" counts; readers keep only the
  # last of a duplicate) whose raw token is 1 (readers turn 1e0 into 1).
  scan=$(scan_top "$f")
  count=$(printf '%s\n' "$scan" | sed -n 1p)
  token=$(printf '%s\n' "$scan" | sed -n 2p)
  case "$count" in
    bad | "") return 1 ;;
  esac
  [ "$count" -gt 1 ] && return 1
  raw=$(read_raw "$f")
  rc=$?
  [ $rc -eq 0 ] || return $rc
  if [ "$count" = 1 ] && [ "$token" = 1 ]; then
    printf '%s\n' "$raw" | sed -n 1p
  else
    echo
  fi
  printf '%s\n' "$raw" | sed -n 2,3p
}

# Walks the file's top-level object (as Flight Deck's reader does) and prints
# the number of "version" keys and the raw token of the first, or "bad" when
# it isn't an object it can walk or holds a trailing comma. Not a full JSON
# check: the readers do that.
scan_top() {
  awk '
    { s = s $0 "\n" }
    function ws() { while (i <= n && index(" \t\n\r", substr(s, i, 1)) > 0) i++ }
    function str(   c, start) {
      if (substr(s, i, 1) != "\"") return 0
      start = i; i++
      while (i <= n) {
        c = substr(s, i, 1)
        if (c == "\\") { i += 2; continue }
        if (c == "\"") break
        i++
      }
      if (i > n) return 0
      i++; raw = substr(s, start, i - start); return 1
    }
    function hexchar(h,   v, k, d) {
      v = 0
      for (k = 1; k <= 4; k++) {
        d = index("0123456789abcdef", tolower(substr(h, k, 1)))
        if (d == 0) return "?"
        v = v * 16 + d - 1
      }
      return (v >= 32 && v < 127) ? sprintf("%c", v) : "?"
    }
    function decode(r,   out, j, c, e) {
      r = substr(r, 2, length(r) - 2); out = ""
      for (j = 1; j <= length(r); j++) {
        c = substr(r, j, 1)
        if (c != "\\") { out = out c; continue }
        j++; e = substr(r, j, 1)
        if (e == "u") { out = out hexchar(substr(r, j + 1, 4)); j += 4 }
        else if (e == "\"" || e == "\\" || e == "/") out = out e
        else out = out "?"
      }
      return out
    }
    function skipval(   c, depth) {
      c = substr(s, i, 1)
      if (c == "\"") return str()
      if (c == "{" || c == "[") {
        depth = 0
        while (i <= n) {
          c = substr(s, i, 1)
          if (c == "\"") { if (!str()) return 0; continue }
          if (c == "{" || c == "[") depth++
          else if (c == "}" || c == "]") { depth--; if (depth == 0) { i++; return 1 } }
          i++
        }
        return 0
      }
      while (i <= n) {
        c = substr(s, i, 1)
        if (c == "," || c == "}" || c == "]" || index(" \t\n\r", c) > 0) break
        i++
      }
      return 1
    }
    function trailing(   c, j) {
      i = 1
      while (i <= n) {
        c = substr(s, i, 1)
        if (c == "\"") { if (!str()) return 1; continue }
        if (c == ",") {
          j = i + 1
          while (j <= n && index(" \t\n\r", substr(s, j, 1)) > 0) j++
          c = substr(s, j, 1)
          if (c == "}" || c == "]") return 1
        }
        i++
      }
      return 0
    }
    END {
      n = length(s)
      if (trailing()) { print "bad"; exit }
      i = 1; ws()
      if (substr(s, i, 1) != "{") { print "bad"; exit }
      i++; count = 0; tok = ""; ws()
      if (substr(s, i, 1) == "}") { print 0; print ""; exit }
      while (1) {
        ws(); if (!str()) { print "bad"; exit }
        key = decode(raw)
        ws(); if (substr(s, i, 1) != ":") { print "bad"; exit }
        i++; ws(); start = i
        if (!skipval()) { print "bad"; exit }
        if (key == "version") { count++; if (count == 1) tok = substr(s, start, i - start) }
        ws(); c = substr(s, i, 1)
        if (c == ",") { i++; continue }
        if (c == "}") break
        print "bad"; exit
      }
      print count; print tok
    }
  ' "$1"
}

# The three fields as each reader sees them (read_fields applies the guards).
read_raw() {
  f=$1
  tool=${LOGBOOK_JSON_TOOL:-}
  if [ -z "$tool" ]; then
    for t in plutil python3 jq; do
      if command -v "$t" >/dev/null 2>&1; then tool=$t; break; fi
    done
  fi
  case "$tool" in
    jq)
      jq -r 'if type != "object" then error("not an object") else
        (.version | if type == "number" and . == 1 then "1" else "" end),
        (.board | if type == "string" then gsub("[\r\n]"; " ") else "" end),
        (.server | if type == "string" then gsub("[\r\n]"; " ") else "" end)
        end' "$f" 2>/dev/null || return 1
      ;;
    plutil)
      # plutil also reads XML and binary plists; take JSON only, like the
      # other readers: the first non-space byte must open an object.
      [ "$(tr -d ' \t\r\n' <"$f" | head -c 1)" = "{" ] || return 1
      plutil -convert json -o /dev/null -- "$f" >/dev/null 2>&1 || return 1
      for k in version board server; do
        want=string
        [ "$k" = version ] && want=integer
        if [ "$(plutil -type "$k" -- "$f" 2>/dev/null)" = "$want" ]; then
          v=$(plutil -extract "$k" raw -o - -- "$f" 2>/dev/null)
          printf '%s' "$v" | tr '\r\n' '  '
        fi
        echo
      done
      ;;
    python3)
      python3 -I -c '
import json, sys
try:
    d = json.load(open(sys.argv[1], encoding="utf-8"))
except Exception:
    sys.exit(1)
if not isinstance(d, dict):
    sys.exit(1)
v = d.get("version")
print(v if isinstance(v, int) and not isinstance(v, bool) else "")
for k in ("board", "server"):
    s = d.get(k)
    print(s.replace("\r", " ").replace("\n", " ") if isinstance(s, str) else "")
' "$f" || return 1
      ;;
    *) return 3 ;;
  esac
}

# The connected server, as an origin.
connected=""
if [ -n "$server_arg" ]; then
  connected=$(origin_of "$server_arg") || {
    connected=""
    out warning "the --server value is not a plain http(s) URL, so it was not used"
  }
elif [ -n "$mcp_arg" ]; then
  url=$(mcp_url)
  if [ -z "$url" ]; then
    out warning "no URL from $mcp_cli mcp get $mcp_name, so the server was not checked"
  else
    connected=$(origin_of "$url") || {
      connected=""
      out warning "the URL from $mcp_cli mcp get $mcp_name is not a plain http(s) URL, so it was not used"
    }
  fi
fi

# 1. The environment (Flight Deck sets it per workspace).
env_board=""
if [ -n "${LOGBOOK_BOARD:-}" ]; then
  candidate=$(lower "$LOGBOOK_BOARD")
  if valid_slug "$candidate"; then
    env_board=$candidate
  else
    out warning "LOGBOOK_BOARD is not a board slug, so it is ignored"
  fi
fi

# 2. The repo's file.
file_reason=""
file="" file_board="" file_origin="" server_check=""
root=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null) || root=""
if [ -z "$root" ]; then
  file_reason=not-a-repo
elif [ ! -f "$root/.logbook/logbook.json" ]; then
  file_reason=no-file
else
  file="$root/.logbook/logbook.json"
  fields=$(read_fields "$file")
  rc=$?
  if [ $rc -eq 3 ]; then
    file_reason=no-json-tool
  elif [ $rc -ne 0 ]; then
    file_reason=invalid-file
  else
    version=$(printf '%s\n' "$fields" | sed -n 1p)
    raw_board=$(printf '%s\n' "$fields" | sed -n 2p)
    raw_server=$(printf '%s\n' "$fields" | sed -n 3p)
    if [ "$version" != 1 ]; then
      file_reason=unsupported-version
    elif [ -z "$raw_board" ]; then
      file_reason=no-board
    elif ! valid_slug "$(lower "$raw_board")"; then
      file_reason=bad-board
    else
      file_board=$(lower "$raw_board")
      if [ -z "$raw_server" ]; then
        file_reason=no-server
      elif ! file_origin=$(origin_of "$raw_server"); then
        file_origin=""
        server_check=invalid
        file_reason=bad-server
      elif [ -z "$connected" ]; then
        server_check=unverified
      elif [ "$file_origin" = "$connected" ]; then
        server_check=match
      else
        server_check=mismatch
        file_reason=server-mismatch
      fi
    fi
  fi
fi

picked=default
if [ -n "$env_board" ]; then
  picked="env"
  out board "$env_board"
  out source env
elif [ -n "$file_board" ] && { [ "$server_check" = match ] || [ "$server_check" = unverified ]; }; then
  picked="file"
  out board "$file_board"
  out source file
else
  out board ""
  out source default
  out reason "$file_reason"
fi
[ -n "$file" ] && out file "$file"
[ -n "$file_board" ] && out file_board "$file_board"
[ -n "$file_origin" ] && out file_server "$file_origin"
[ -n "$connected" ] && out connected_server "$connected"
[ -n "$server_check" ] && out server_check "$server_check"
if [ -n "$env_board" ] && [ -n "$file_board" ] && [ "$env_board" != "$file_board" ]; then
  out warning "LOGBOOK_BOARD ($env_board) overrides the repo's board ($file_board)"
fi
if [ "$picked" = file ] && [ -n "$file_origin" ] && [ -z "$connected" ]; then
  out warning "the connected server is unknown, so the file's server ($file_origin) was not checked"
fi
if [ "$server_check" = invalid ]; then
  out warning "the file's server is not a plain http(s) URL, so its board is not used"
fi
exit 0
