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
#                         outside-repo, dangling-link, not-a-folder,
#                         no-json-tool, invalid-file, unsupported-version,
#                         no-board, bad-board, no-server, bad-server,
#                         server-mismatch
#   file=<path>           when .logbook/logbook.json exists and is read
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
# reader and writer implement too: read only at the git top; at most 64 KiB,
# valid UTF-8 with no NUL byte, exactly one JSON object with nothing after it;
# exactly one top-level "version" key, the JSON integer 1 (not 1.0, 1e0,
# "1"); at most one top-level "board" and "server" key (keys compared decoded; nested keys are
# ignored); no trailing commas; .logbook a folder and neither it nor the file a
# link that leads out of the repo (a link that stays inside is fine); "board"
# ASCII, never trimmed, lowercased, then ^[a-z0-9][a-z0-9-]{0,63}$ (LOGBOOK_BOARD
# too); "server" required, printable ASCII (0x21-0x7e),
# http(s)://host[:port][/path], the host a DNS name of [a-z0-9.-] or a
# bracketed IPv6 literal (with a ":"), a port in 1-65535 (not empty), no user, query or
# fragment, at most 2048 characters; the path's other characters are not
# checked. A NUL or other control character in the board or server is
# refused, never stripped; so is one in a link target, along with C1
# controls and invisible Unicode format characters (see odd_name). A UTF-8 byte order mark
# makes the file invalid. Servers are compared by scheme, host (one leading
# "www." dropped) and effective port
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
NL='
'
SOH=$(printf '\001')
# UTF-8 byte patterns for odd_name (C1 controls, Unicode format characters).
ODD_BYTES=$(printf '\302[\200-\237]|\302\255|\330\234|\342\200[\213-\217]|\342\200[\252-\256]|\342\201[\240-\244]|\342\201[\246-\251]|\357\273\277')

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

# Lowercase ASCII only (LC_ALL=C), and a newline becomes \001 so a value's
# trailing newline can't be eaten by $(...) and pass as trimmed.
lower() { printf '%s' "$1" | tr 'A-Z\n' 'a-z\001'; }

# A board slug as the server makes them ("personal", "personal-2"), already
# lowercased by the caller. Anything else is refused rather than passed to a tool.
valid_slug() {
  case "$1" in
    "" | [!a-z0-9]* | *[!a-z0-9-]*) return 1 ;;
  esac
  [ ${#1} -le 64 ]
}

# Prints scheme://host[:port] of a strict http(s) URL, lowercased, with the
# default port and one leading www. dropped. The contract (amendment 3):
#   - printable ASCII only (0x21-0x7e: no space, control, C1 or non-ASCII
#     byte), so the 2048 limit is bytes and characters alike;
#   - scheme http or https;
#   - host a DNS name of [a-z0-9.-] (no "_", no percent-encoding) or a
#     bracketed IPv6 literal ([::1], which Flight Deck writes for local dev);
#   - no user part (no "@" before the path), an optional port of digits in
#     1-65535 (leading zeros allowed; "host:" with no digits is refused);
#   - an optional path, ignored whatever its (printable ASCII) characters,
#     but no "?" or "#": those would start a query or fragment, refused.
# Fails on anything else.
origin_of() {
  [ ${#1} -le 2048 ] || return 1
  case "$1" in
    *[![:graph:]]* | *"?"* | *"#"*) return 1 ;;   # [:graph:] in LC_ALL=C is 0x21-0x7e
  esac
  case "$1" in
    [Hh][Tt][Tt][Pp]://* | [Hh][Tt][Tt][Pp][Ss]://*) ;;
    *) return 1 ;;
  esac
  scheme=$(lower "${1%%://*}")
  rest=${1#*://}
  authority=$(lower "${rest%%/*}")   # up to the first "/", or all of it
  case "$authority" in
    "["*) # [ipv6]   or   [ipv6]:port
      case "$authority" in *"]"*) ;; *) return 1 ;; esac
      inner=${authority#"["}
      inner=${inner%%"]"*}
      host="[$inner]"
      after=${authority#"$host"}
      case "$inner" in
        "" | *[!0-9a-f:.]*) return 1 ;;   # hex digits, ":" and "." only
        *:*) ;;                            # an IPv6 literal always has a ":"
        *) return 1 ;;                     # [1.2.3.4], [.], [...] are not
      esac
      case "$after" in
        "") port="" ;;
        :*) port=${after#:}; [ -n "$port" ] || return 1 ;;
        *) return 1 ;;
      esac
      ;;
    *)
      host=${authority%%:*}
      case "$authority" in
        *:*) port=${authority#*:}; [ -n "$port" ] || return 1 ;;
        *) port="" ;;
      esac
      case "$host" in
        "" | *[!a-z0-9.-]*) return 1 ;;
      esac
      ;;
  esac
  if [ -n "$port" ]; then
    case "$port" in *[!0-9]*) return 1 ;; esac
    port=$(printf '%s' "$port" | sed -E 's/^0+([0-9])/\1/')
    [ ${#port} -le 5 ] && [ "$port" -ge 1 ] && [ "$port" -le 65535 ] || return 1
    { [ "$scheme" = https ] && [ "$port" = 443 ]; } && port=""
    { [ "$scheme" = http ] && [ "$port" = 80 ]; } && port=""
  fi
  host=${host#www.}
  printf '%s://%s%s\n' "$scheme" "$host" "${port:+:$port}"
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
  # At most 64 KiB, checked before any parsing (scan_top is linear but slow
  # in awk on a big file, and no real board file comes near this).
  size=$(wc -c <"$f" | tr -d ' ')
  [ "$size" -le 65536 ] || return 1
  # Valid UTF-8 throughout, even in values nobody reads (jq would take
  # \xff\xfe in a string; plutil, python3 and Flight Deck refuse it).
  valid_utf8 "$f" || return $?
  # No raw NUL byte anywhere: awk stops a line at one, so scan_top would
  # never see what follows it (jq took a NUL after the closing brace).
  [ "$(tr -d '\000' <"$f" | wc -c | tr -d ' ')" = "$size" ] || return 1
  # The structure as written, the same way for every reader, from scan_top
  # (top level only; nested keys never count): no trailing comma anywhere
  # (plutil would take one); at most one top-level "version", "board" and
  # "server" each, keys compared decoded (readers keep only the last of a
  # duplicate); and the version counts only as the raw token 1 (readers turn
  # 1e0 into 1).
  scan=$(scan_top "$f")
  count=$(printf '%s\n' "$scan" | sed -n 1p)
  token=$(printf '%s\n' "$scan" | sed -n 2p)
  boards=$(printf '%s\n' "$scan" | sed -n 3p)
  servers=$(printf '%s\n' "$scan" | sed -n 4p)
  case "$count" in
    bad | "") return 1 ;;
  esac
  [ "$count" -gt 1 ] || [ "$boards" -gt 1 ] || [ "$servers" -gt 1 ] && return 1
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

# 0 when file $1 is valid UTF-8, 1 when not, 3 when nothing here can tell.
# python3 first: it is strict (no surrogates, nothing above U+10FFFF), where
# macOS iconv lets an F4 90 80 80 sequence through; iconv (macOS, glibc)
# otherwise, which still catches stray, truncated and overlong bytes.
valid_utf8() {
  if command -v python3 >/dev/null 2>&1; then
    python3 -I -c 'import sys; open(sys.argv[1], "rb").read().decode("utf-8")' "$1" 2>/dev/null
  elif command -v iconv >/dev/null 2>&1; then
    iconv -f UTF-8 -t UTF-8 "$1" >/dev/null 2>&1
  else
    return 3
  fi
}

# scan_top FILE
#
# Walks the top level of the file's JSON object, the same walk as Flight Deck's
# LogbookRepoFile.versionTokens (logbook-mac bca5aaa), and prints four lines:
#
#   <count>   how many top-level keys decode to "version" (0, 1, 2, ...)
#   <token>   the raw text of the first one's value, exactly as written
#             (1, 1.0, 1e0, "1", true, ...); empty when count is 0
#   <boards>  how many top-level keys decode to "board"
#   <servers> how many top-level keys decode to "server"
#
# or the single line "bad" when the text is not something it can walk: not an
# object at the top, anything but whitespace after that object's closing "}",
# an unpaired surrogate escape in any string (even one nobody reads), an unterminated string, a missing ":" or ",", or a
# trailing comma anywhere (before a "}" or "]", at any depth).
#
# Why it exists: the JSON readers (plutil, python3, jq) agree on values but not
# on these. Every one keeps only the LAST of a duplicate key; jq and python3
# turn 1e0 into 1 (and older jq 1.0 too); plutil takes a trailing comma. The
# contract is about the text as written, so read_fields decides from this walk:
# "bad", or more than one of any of the three keys, is invalid-file, and the
# version counts only when count is 1 and token is exactly 1.
#
# What it is NOT: a JSON validator. It only needs to be right on text that a
# reader then accepts; read_raw still parses the file with a real reader, and
# anything the reader refuses is invalid-file anyway. So it may stay lax where
# laxness cannot change the answer: it does not check numbers, literals or
# what sits inside nested values beyond skipping them correctly.
#
# How it walks (byte by byte, LC_ALL=C is exported, so non-ASCII bytes are
# just bytes inside strings and never mistaken for structure):
#   - trailing() first scans the whole text once, skipping strings, and fails
#     on any "," whose next non-space byte is "}" or "]".
#   - The main loop expects "{", then pairs of  string ":" value  separated by
#     ",", ending in "}". Whitespace is the four JSON blanks only.
#   - str() reads a string literal from its opening quote to the first quote
#     not preceded by a backslash escape (a backslash always consumes the next
#     byte, so \" and \\ are handled), leaving i just past the closing quote and
#     its raw text, quotes included, in the global "raw". It also fails on a
#     \u escape that is not four hex digits or an unpaired surrogate; since
#     trailing() passes every string in the file through it, that covers
#     strings at any depth.
#   - decode() turns a key literal into its value so an escaped key counts:
#     "version" is "version". It decodes \" \\ \/ and \uXXXX below 0x7f
#     (printable ASCII); any other escape becomes "?", which can never be part
#     of "version", so a key that needs it can never be counted by mistake.
#   - skipval() steps over one value: a string via str(); an object or array
#     by counting brackets, skipping strings so brackets inside them do not
#     count; anything else (a number or literal) up to the next blank, ",",
#     "}" or "]". The text it stepped over is the token.
# Only depth 1 is ever looked at for keys: nested objects are skipped whole,
# so {"m":{"version":1}} never counts as a version.
scan_top() {
  awk '
    # Read the whole file into s, keeping the newlines.
    { s = s $0 "\n" }

    # Skip JSON whitespace at i.
    function ws() { while (i <= n && index(" \t\n\r", substr(s, i, 1)) > 0) i++ }

    # Four hex digits to their value, or -1 when they are not four hex digits.
    function hexval(h,   v, k, d) {
      if (length(h) != 4) return -1
      v = 0
      for (k = 1; k <= 4; k++) {
        d = index("0123456789abcdef", tolower(substr(h, k, 1)))
        if (d == 0) return -1
        v = v * 16 + d - 1
      }
      return v
    }

    # A string literal starting at i (must be a quote). On success: i is just
    # past the closing quote, raw holds the literal with its quotes, returns 1.
    # Returns 0 when there is no quote at i, the string never closes, a \u
    # escape is not four hex digits, or a surrogate escape is unpaired: a
    # high one (D800-DBFF) must be followed at once by a \u low one
    # (DC00-DFFF), and a low one may not stand alone. Swift and plutil refuse
    # those, jq turns a lone low one into U+FFFD, python3 keeps it.
    function str(   c, start, h, l) {
      if (substr(s, i, 1) != "\"") return 0
      start = i; i++
      while (i <= n) {
        c = substr(s, i, 1)
        if (c == "\\") {
          if (substr(s, i + 1, 1) != "u") { i += 2; continue }   # \" \\ \n ...: skip both bytes
          h = hexval(substr(s, i + 2, 4))
          if (h < 0) return 0
          if (h >= 55296 && h <= 56319) {                # high surrogate
            if (substr(s, i + 6, 2) != "\\u") return 0
            l = hexval(substr(s, i + 8, 4))
            if (l < 56320 || l > 57343) return 0          # not followed by a low one
            i += 12; continue
          }
          if (h >= 56320 && h <= 57343) return 0          # a lone low surrogate
          i += 6; continue
        }
        if (c == "\"") break
        i++
      }
      if (i > n) return 0
      i++; raw = substr(s, start, i - start); return 1
    }

    # Four hex digits to their character when printable ASCII, else "?".
    function hexchar(h,   v, k, d) {
      v = 0
      for (k = 1; k <= 4; k++) {
        d = index("0123456789abcdef", tolower(substr(h, k, 1)))
        if (d == 0) return "?"
        v = v * 16 + d - 1
      }
      return (v >= 32 && v < 127) ? sprintf("%c", v) : "?"
    }

    # A key literal (quotes included) to its decoded text, enough to tell
    # whether it is "version"; see the header for what becomes "?".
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

    # Step over one value starting at i. Returns 0 if it runs off the end.
    function skipval(   c, depth) {
      c = substr(s, i, 1)
      if (c == "\"") return str()
      if (c == "{" || c == "[") {
        depth = 0
        while (i <= n) {
          c = substr(s, i, 1)
          if (c == "\"") { if (!str()) return 0; continue }   # brackets in strings do not count
          if (c == "{" || c == "[") depth++
          else if (c == "}" || c == "]") { depth--; if (depth == 0) { i++; return 1 } }
          i++
        }
        return 0
      }
      # A number or literal: up to the next blank or structural byte.
      while (i <= n) {
        c = substr(s, i, 1)
        if (c == "," || c == "}" || c == "]" || index(" \t\n\r", c) > 0) break
        i++
      }
      return 1
    }

    # 1 when a "," is followed (after blanks) by "}" or "]" anywhere outside a
    # string, or a string never closes; else 0.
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
      if (substr(s, i, 1) != "{") { print "bad"; exit }   # the top must be an object
      i++; count = 0; tok = ""; boards = 0; servers = 0; ws()
      if (substr(s, i, 1) == "}") {   # {} has no keys
        i++; ws(); if (i <= n) { print "bad"; exit }   # nothing may follow it
        print 0; print ""; print 0; print 0; exit
      }
      while (1) {
        ws(); if (!str()) { print "bad"; exit }   # a key
        key = decode(raw)
        ws(); if (substr(s, i, 1) != ":") { print "bad"; exit }
        i++; ws(); start = i
        if (!skipval()) { print "bad"; exit }   # its value
        if (key == "version") { count++; if (count == 1) tok = substr(s, start, i - start) }
        else if (key == "board") boards++
        else if (key == "server") servers++
        ws(); c = substr(s, i, 1)
        if (c == ",") { i++; continue }   # another pair
        if (c == "}") break               # the end of the top object
        print "bad"; exit
      }
      # Exactly one object: only whitespace may follow its closing brace
      # (jq would read {...}{...} as two documents).
      i++; ws(); if (i <= n) { print "bad"; exit }
      print count; print tok; print boards; print servers
    }
  ' "$1"
}

# The file's text with every \u0000 escape written as \u0001 (see the plutil
# reader). A backslash always takes the next byte with it, so the six
# characters after an escaped backslash ("\\u0000", which is text, not a
# NUL) are left as they are. JSON has no backslash outside a string.
nul_escapes() {
  awk '
    { s = s $0 "\n" }
    END {
      n = length(s); i = 1
      while (i <= n) {
        j = index(substr(s, i), "\\")
        if (j == 0) { printf "%s", substr(s, i); break }
        printf "%s", substr(s, i, j - 1)
        i += j - 1
        if (substr(s, i + 1, 5) == "u0000") { printf "%s", "\\u0001"; i += 6 }
        else { printf "%s", substr(s, i, 2); i += 2 }
      }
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
        (.board | if type == "string" then gsub("[\u0000\r\n]"; "\u0001") else "" end),
        (.server | if type == "string" then gsub("[\u0000\r\n]"; "\u0001") else "" end)
        end' "$f" 2>/dev/null || return 1
      ;;
    plutil)
      # plutil also reads XML and binary plists; take JSON only, like the
      # other readers: the first non-space byte must open an object.
      [ "$(tr -d ' \t\r\n' <"$f" | head -c 1)" = "{" ] || return 1
      # An escaped NUL (\u0000) in any string: plutil on newer macOS refuses
      # the whole file for it ("Unsupported escaped (unicode) null"), where
      # older plutil, python3 and jq decode it. So the readers agree, plutil
      # is then given the text with each such escape written as \u0001,
      # which is what a decoded NUL becomes below anyway: in the board or
      # server it is still refused as a control character, and anywhere else
      # it is still ignored.
      nul=""
      grep -q '\\u0000' "$f" && nul=1
      pl() {
        if [ -n "$nul" ]; then nul_escapes "$f" | plutil "$@" -- -; else plutil "$@" -- "$f"; fi
      }
      pl -convert json -o /dev/null >/dev/null 2>&1 || return 1
      for k in version board server; do
        want=string
        [ "$k" = version ] && want=integer
        if [ "$(pl -type "$k" 2>/dev/null)" = "$want" ]; then
          # $(...) drops NUL bytes and trailing newlines, so NUL, CR and LF
          # become \001 inside the pipe, before the capture: a value can then
          # never lose a byte, and \001 is refused later as a control
          # character. plutil ends the value with one newline of its own, now
          # one \001 at the end, which is dropped; the "." sentinel keeps
          # $(...) from touching anything else.
          v=$(pl -extract "$k" raw -o - 2>/dev/null | tr '\000\r\n' '\001\001\001'; echo .)
          v=${v%.}
          v=${v%"$SOH"}
          printf '%s' "$v"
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
# json decodes a lone surrogate escape ("\ud800", "\udc00", or a high one
# not followed by a low one) into a str that is not valid Unicode; Swift,
# plutil and jq refuse such a file, so refuse it too, wherever the string
# is (keys included). A valid pair has already become one code point and
# encodes fine. Iterative, so deep nesting cannot hit the recursion limit.
todo = [d]
while todo:
    x = todo.pop()
    if isinstance(x, dict):
        todo.extend(x.keys())
        todo.extend(x.values())
    elif isinstance(x, list):
        todo.extend(x)
    elif isinstance(x, str):
        try:
            x.encode("utf-8")
        except UnicodeEncodeError:
            sys.exit(1)
v = d.get("version")
print(v if isinstance(v, int) and not isinstance(v, bool) else "")
for k in ("board", "server"):
    s = d.get(k)
    # NUL, CR and LF would be lost or split the line in the shell: mark them
    # \x01, a control character that is refused later.
    print(s.replace("\x00", "\x01").replace("\r", "\x01").replace("\n", "\x01") if isinstance(s, str) else "")
' "$f" || return 1
      ;;
    *) return 3 ;;
  esac
}

# Sets rp to the physical path of an existing path, following every link,
# without realpath (older macOS has none): readlink -n for each link hop, then
# cd -P / pwd -P for the folder.
#
# Nothing here passes through a bare $(...), which drops trailing newlines: a
# link to "X<newline>" next to a real "X" would otherwise resolve to the wrong
# thing. Every capture appends a sentinel "x" and strips it with exactly one
# newline, and folders and basenames come from parameter expansion, not
# dirname/basename. Any link target or resolved path holding a control
# character (a newline included) is refused outright.
#
# Returns 0 with rp set; 1 for a dangling link, a loop (40 hops), or anything
# it can't enter; 2 for a control character.
real_path() {
  p=$1
  hops=0
  while [ -L "$p" ]; do
    hops=$((hops + 1))
    [ "$hops" -le 40 ] || return 1
    # -n prints the target exactly (macOS, GNU and busybox all take it):
    # plain macOS readlink adds no newline when the target already ends in
    # one, so its output can't be trusted to the byte.
    t=$(readlink -n -- "$p" && echo x) || return 1
    t=${t%x}
    [ -n "$t" ] || return 1
    odd_name "$t" && return 2
    case "$t" in
      /*) p=$t ;;
      *) p=$(parent_of "$p")/$t ;;
    esac
  done
  [ -e "$p" ] || return 1
  if [ -d "$p" ]; then
    rp=$(cd -P -- "$p" 2>/dev/null && pwd -P && echo x) || return 1
  else
    rp=$(cd -P -- "$(parent_of "$p")" 2>/dev/null && pwd -P && echo x) || return 1
  fi
  rp=${rp%x}
  rp=${rp%"$NL"}
  [ -d "$p" ] || rp=${rp%/}/${p##*/}
  odd_name "$rp" && return 2
  return 0
}

# True when path text $1 holds a character no honest path needs, as Flight
# Deck refuses it: a C0 control or DEL, a C1 control (UTF-8 C2 80-C2 9F,
# U+0085 included), or an invisible Unicode format character that can make a
# path read as something else: U+00AD, U+061C, U+200B-U+200F, U+202A-U+202E
# (U+202E reverses text), U+2060-U+2064, U+2066-U+2069 and U+FEFF. Matched as
# UTF-8 bytes under LC_ALL=C. grep sees no newline here: the control check
# runs first and catches it.
odd_name() {
  case "$1" in *[[:cntrl:]]*) return 0 ;; esac
  printf '%s\n' "$1" | grep -Eq "$ODD_BYTES"
}

# The folder holding path $1, by parameter expansion ($1 never ends in "/").
parent_of() {
  case "$1" in
    */*) d=${1%/*}; printf '%s' "${d:-/}" ;;
    *) printf . ;;
  esac
}

# True when physical path $1 is the repo's top ($real_root) or inside it.
inside_repo() {
  [ "$1" = "$real_root" ] && return 0
  case "$1" in
    "$real_root"/*) return 0 ;;
  esac
  return 1
}

# Why .logbook/logbook.json under the git top $1 can't be used, as a reason
# word, or nothing when it may be read (or doesn't exist). Mirrors Flight
# Deck's LogbookRepoFile.escape(in:): .logbook must resolve to a folder inside
# the repo, and the file, when it is a link, must resolve inside the repo too.
location_problem() {
  folder="$1/.logbook"
  [ -e "$folder" ] || [ -L "$folder" ] || return 0
  real_root=$(cd -P -- "$1" 2>/dev/null && pwd -P && echo x) || { echo outside-repo; return 0; }
  real_root=${real_root%x}
  real_root=${real_root%"$NL"}
  odd_name "$real_root" && { echo outside-repo; return 0; }
  real_path "$folder"
  case $? in
    0) ;;
    2) echo outside-repo; return 0 ;;   # a control character in a target or path
    *) echo dangling-link; return 0 ;;
  esac
  if ! inside_repo "$rp"; then echo outside-repo; return 0; fi
  if [ ! -d "$rp" ]; then echo not-a-folder; return 0; fi
  if [ -L "$folder/logbook.json" ]; then
    real_path "$folder/logbook.json"
    case $? in
      0) ;;
      2) echo outside-repo; return 0 ;;
      *) echo dangling-link; return 0 ;;
    esac
    if ! inside_repo "$rp"; then echo outside-repo; return 0; fi
  fi
  return 0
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
# The sentinel keeps a top whose name ends in a newline from being cut short
# (location_problem then refuses it as a control character).
root=$(git -C "$dir" rev-parse --show-toplevel 2>/dev/null && echo x) || root=""
root=${root%x}
root=${root%"$NL"}
where=""
[ -n "$root" ] && where=$(location_problem "$root")
if [ -z "$root" ]; then
  file_reason=not-a-repo
elif [ -n "$where" ]; then
  file_reason=$where
elif [ ! -e "$root/.logbook/logbook.json" ]; then
  file_reason=no-file
elif [ ! -f "$root/.logbook/logbook.json" ]; then
  file_reason=invalid-file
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
