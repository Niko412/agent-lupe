# shellcheck shell=sh
# Agent Lupe collector (POSIX). Run as `sh -s` over ssh, with the AL_* parameter header written in front of it.
# Read-only: it only reads the config folder's projects/*/*.jsonl, projects/*/*/subagents/agent-*.jsonl and
# sessions/<digits>.json, and keeps its own state in a private temp folder that is removed on exit.
# One frame per line on stdout: HELLO, CLOCK, FILE, RESET, DATA, STATUS, GONE, END. Paths and payloads are base64.
# The script loops until stdout closes (the ssh connection dropped).

: "${AL_WINDOW:=60}" "${AL_TAIL:=2097152}" "${AL_MAXLINE:=4194304}" "${AL_INTERVAL:=3}" "${AL_EXCLUDE:=}"

AL_CFG=${CLAUDE_CONFIG_DIR:-$HOME/.claude}
AL_CHUNK=196608
AL_PIDS=''

AL_ST=$(mktemp -d "${TMPDIR:-/tmp}/agent-lupe.XXXXXX") || exit 1
trap 'rm -rf "$AL_ST"' EXIT
trap 'exit 0' HUP INT TERM PIPE
: > "$AL_ST/files"

b64() {
  base64 | tr -d '\n'
}

file_mtime() {
  m=$(stat -c %Y "$1" 2>/dev/null) || m=$(stat -f %m "$1" 2>/dev/null) || m=0
  printf '%s' "$m"
}


send_data() {
  f=$1
  pos=$2
  size=$3
  enc=$(printf '%s' "$f" | b64)
  while [ "$pos" -lt "$size" ]; do
    n=$((size - pos))
    [ "$n" -gt "$AL_CHUNK" ] && n=$AL_CHUNK
    chunk=$(tail -c +$((pos + 1)) "$f" 2>/dev/null | head -c "$n" | b64)
    [ -n "$chunk" ] || break
    pad=0
    case $chunk in
      *==) pad=2 ;;
      *=) pad=1 ;;
    esac
    got=$(( ${#chunk} * 3 / 4 - pad ))
    printf 'DATA %s %s %s\n' "$enc" "$pos" "$chunk"
    pos=$((pos + got))
  done
  AL_POS=$pos
}

# scan_file <path> <recorded offset or empty>
scan_file() {
  f=$1
  off=$2
  [ -f "$f" ] || return 0
  [ ! -L "$f" ] || return 0
  case $f in
    *'
'*) return 0 ;;
  esac
  size=$(wc -c < "$f" 2>/dev/null) || return 0
  size=$((size + 0))
  tailstart=$((size - AL_TAIL))
  [ "$tailstart" -gt 0 ] || tailstart=0
  reset=0
  if [ -z "$off" ]; then
    start=$tailstart
  elif [ "$size" -eq "$off" ]; then
    printf '%s %s\n' "$off" "$f" >> "$AL_ST/new"
    return 0
  elif [ "$size" -lt "$off" ]; then
    reset=1
    start=$tailstart
  else
    start=$off
  fi
  enc=$(printf '%s' "$f" | b64)
  printf 'FILE %s %s %s000\n' "$enc" "$size" "$(file_mtime "$f")"
  [ "$reset" -eq 0 ] || printf 'RESET %s\n' "$enc"
  AL_POS=$start
  send_data "$f" "$start" "$size"
  printf '%s %s\n' "$AL_POS" "$f" >> "$AL_ST/new"
}

scan_status() {
  cur=''
  for sf in "$AL_CFG"/sessions/*.json; do
    [ -f "$sf" ] || continue
    [ ! -L "$sf" ] || continue
    pid=${sf##*/}
    pid=${pid%.json}
    case $pid in
      '' | 0* | *[!0-9]*) continue ;;
    esac
    [ ${#pid} -le 10 ] || continue
    body=$(head -c 65536 "$sf" 2>/dev/null | b64)
    alive=0
    err=$(kill -0 "$pid" 2>&1) && alive=1
    case $err in
      *ermitted*) alive=1 ;;
    esac
    printf 'STATUS %s %s %s\n' "$pid" "$alive" "$body"
    cur="$cur $pid"
  done
  for p in $AL_PIDS; do
    case " $cur " in
      *" $p "*) ;;
      *) printf 'GONE %s\n' "$p" ;;
    esac
  done
  AL_PIDS=$cur
}

# True when the path is projects/<slug>/<file>.jsonl or projects/<slug>/<session>/subagents/agent-<id>.jsonl and
# the slug is not excluded. Sets AL_OK=1 or 0.
wanted() {
  AL_OK=0
  rel=${1#"$AL_CFG"/projects/}
  [ "$rel" != "$1" ] || return 0
  slug=${rel%%/*}
  rest=${rel#*/}
  [ "$rest" != "$rel" ] || return 0
  case " $AL_EXCLUDE " in
    *" $slug "*) return 0 ;;
  esac
  case $rest in
    */*)
      sub=${rest#*/}
      case $sub in
        subagents/agent-*/*) ;;
        subagents/agent-*.jsonl) AL_OK=1 ;;
      esac
      ;;
    *.jsonl) AL_OK=1 ;;
  esac
}

cycle() {
  now=$(date +%s)
  printf 'CLOCK %s000\n' "$now"
  : > "$AL_ST/new"
  # Files already followed are checked every cycle; any other file only if it changed inside the window, which one
  # find pass selects without a process per file.
  sed 's/^[0-9]* //' "$AL_ST/files" > "$AL_ST/paths"
  while IFS= read -r line; do
    wanted "${line#* }"
    [ "$AL_OK" -eq 1 ] || continue
    scan_file "${line#* }" "${line%% *}"
  done < "$AL_ST/files"
  if [ -d "$AL_CFG/projects" ]; then
    find "$AL_CFG/projects" -type f -name '*.jsonl' -mmin "-$AL_WINDOW" > "$AL_ST/recent" 2>/dev/null
    while IFS= read -r f; do
      wanted "$f"
      [ "$AL_OK" -eq 1 ] || continue
      grep -Fxq -- "$f" "$AL_ST/paths" && continue
      scan_file "$f" ''
    done < "$AL_ST/recent"
  fi
  mv "$AL_ST/new" "$AL_ST/files"
  scan_status
  printf 'END\n'
}

printf 'HELLO 1 posix\n'
while :; do
  cycle
  sleep "$AL_INTERVAL"
done
