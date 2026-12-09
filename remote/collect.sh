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

# The offset recorded for a path in the previous cycle, or nothing.
known_offset() {
  AL_P=$1 awk '{ i = index($0, " "); if (substr($0, i + 1) == ENVIRON["AL_P"]) { print substr($0, 1, i - 1); exit } }' "$AL_ST/files"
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
    got=$(( ${#chunk} / 4 * 3 - pad ))
    printf 'DATA %s %s %s\n' "$enc" "$pos" "$chunk"
    pos=$((pos + got))
  done
  AL_POS=$pos
}

scan_file() {
  f=$1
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
  off=$(known_offset "$f")
  if [ -z "$off" ]; then
    [ "$(file_mtime "$f")" -ge "$AL_CUTOFF" ] || return 0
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
      '' | *[!0-9]*) continue ;;
    esac
    [ ${#pid} -le 10 ] && [ "$((pid + 0))" -gt 0 ] || continue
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

cycle() {
  now=$(date +%s)
  printf 'CLOCK %s000\n' "$now"
  AL_CUTOFF=$((now - AL_WINDOW * 60))
  : > "$AL_ST/new"
  for pdir in "$AL_CFG"/projects/*/; do
    [ -d "$pdir" ] || continue
    slug=${pdir%/}
    slug=${slug##*/}
    case " $AL_EXCLUDE " in
      *" $slug "*) continue ;;
    esac
    for f in "$pdir"*.jsonl "$pdir"*/subagents/agent-*.jsonl; do
      scan_file "$f"
    done
  done
  mv "$AL_ST/new" "$AL_ST/files"
  scan_status
  printf 'END\n'
}

printf 'HELLO 1 posix\n'
while :; do
  cycle
  sleep "$AL_INTERVAL"
done
