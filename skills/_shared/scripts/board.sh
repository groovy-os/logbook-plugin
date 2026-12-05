#!/bin/sh
# Which logbook board does this repo's work belong on?
#
#   sh board.sh [--server <url of the connected logbook MCP server>] [--dir <path>]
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
#                         no-board, bad-board, server-mismatch
#   file=<path>           when .logbook/logbook.json exists
#   file_board=<slug>     the file's board, when it has one
#   file_server=<url>     the file's server, when it has one
#   server_check=match|mismatch|unverified   whenever the file's board is read
#   warning=<text>        zero or more
#
# Server URLs are compared by origin (scheme, host, port), ignoring a leading
# "www." and any path, so https://www.logbk.dev matches https://logbk.dev/api/mcp.
# The file is read with jq, then plutil (macOS), then python3: no new
# dependencies. LOGBOOK_JSON_TOOL=jq|plutil|python3 forces one (for tests).

usage() {
  echo "usage: sh board.sh [--server <url>] [--dir <path>]" >&2
  exit 2
}

server_arg=""
dir="."
while [ $# -gt 0 ]; do
  case "$1" in
    --server) [ $# -ge 2 ] || usage; server_arg=$2; shift 2 ;;
    --server=*) server_arg=${1#--server=}; shift ;;
    --dir) [ $# -ge 2 ] || usage; dir=$2; shift 2 ;;
    --dir=*) dir=${1#--dir=}; shift ;;
    *) usage ;;
  esac
done

# A board slug as list_boards gives it ("personal" included). Anything else is
# refused rather than passed to a tool.
valid_slug() {
  case "$1" in
    "" | *[!A-Za-z0-9._-]*) return 1 ;;
  esac
  [ ${#1} -le 100 ]
}

# scheme://host[:port], lowercased, default port and leading www. dropped.
origin_of() {
  u=$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')
  case "$u" in
    *://*) ;;
    *) u="https://$u" ;;
  esac
  printf '%s\n' "$u" | sed -E \
    -e 's#^([a-z][a-z0-9+.-]*://)([^/@]*@)?([^/?#]*).*$#\1\3#' \
    -e 's#^(https://[^/]*):443$#\1#' \
    -e 's#^(http://[^/]*):80$#\1#' \
    -e 's#://www\.#://#'
}

# Prints three lines (version, board, server); a field that is absent or of the
# wrong type prints empty. Returns 1 when the file is not valid JSON, 3 when no
# reader is available.
read_fields() {
  f=$1
  tool=${LOGBOOK_JSON_TOOL:-}
  if [ -z "$tool" ]; then
    for t in jq plutil python3; do
      if command -v "$t" >/dev/null 2>&1; then tool=$t; break; fi
    done
  fi
  case "$tool" in
    jq)
      jq -r 'if type != "object" then error("not an object") else
        (.version | if type == "number" then tostring else "" end),
        (.board | if type == "string" then gsub("[\r\n]"; " ") else "" end),
        (.server | if type == "string" then gsub("[\r\n]"; " ") else "" end)
        end' "$f" 2>/dev/null || return 1
      ;;
    plutil)
      # Valid JSON whose top level is an object.
      [ "$(plutil -convert json -o - "$f" 2>/dev/null | head -c 1)" = "{" ] || return 1
      for k in version board server; do
        want=string
        [ "$k" = version ] && want=integer
        if [ "$(plutil -type "$k" "$f" 2>/dev/null)" = "$want" ]; then
          v=$(plutil -extract "$k" raw -o - "$f" 2>/dev/null)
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

out() { printf '%s=%s\n' "$1" "$2"; }

# 1. The environment (Flight Deck sets it per workspace).
env_board=""
if [ -n "${LOGBOOK_BOARD:-}" ]; then
  if valid_slug "$LOGBOOK_BOARD"; then
    env_board=$LOGBOOK_BOARD
  else
    out warning "LOGBOOK_BOARD is not a board slug, so it is ignored"
  fi
fi

# 2. The repo's file.
file_reason=""
file="" file_board="" file_server="" server_check=""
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
    file_server=$(printf '%s\n' "$fields" | sed -n 3p)
    if [ "$version" != 1 ]; then
      file_reason=unsupported-version
    elif [ -z "$raw_board" ]; then
      file_reason=no-board
    elif ! valid_slug "$raw_board"; then
      file_reason=bad-board
    else
      file_board=$raw_board
      if [ -z "$file_server" ] || [ -z "$server_arg" ]; then
        server_check=unverified
      elif [ "$(origin_of "$file_server")" = "$(origin_of "$server_arg")" ]; then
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
elif [ -n "$file_board" ] && [ "$server_check" != mismatch ]; then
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
[ -n "$file_server" ] && out file_server "$file_server"
[ -n "$server_check" ] && out server_check "$server_check"
if [ -n "$env_board" ] && [ -n "$file_board" ] && [ "$env_board" != "$file_board" ]; then
  out warning "LOGBOOK_BOARD ($env_board) overrides the repo's board ($file_board)"
fi
if [ "$picked" = file ] && [ -n "$file_server" ] && [ -z "$server_arg" ]; then
  out warning "the connected server was not given, so the file's server ($file_server) was not checked"
fi
exit 0
