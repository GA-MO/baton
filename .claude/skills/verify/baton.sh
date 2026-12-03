#!/bin/bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
SCRATCH=${VERIFY_SCRATCH:-$ROOT/.twin-scratch/baton}
PORT=${TWIN_PORT:-}
if ! [[ $PORT =~ ^[1-9][0-9]{0,4}$ ]] || [ "$PORT" -gt 65535 ] || [ "$PORT" = 9333 ]; then
  echo "baton.sh: set TWIN_PORT to a free port other than 9333 (got '$PORT')" >&2
  exit 2
fi

export BATON_HOME=$SCRATCH/home BATON_PORT=$PORT
export BATON_USERS_CHROME_ARGS="--user-data-dir=$SCRATCH/users-chrome --use-mock-keychain --no-first-run --no-default-browser-check"

ours() { /bin/ps -axww -o pid=,command= | grep -F -- "$SCRATCH" | grep -v grep || true; }
listening() { /usr/sbin/lsof -nP -iTCP:"$PORT" -sTCP:LISTEN || true; }

case "${1:-}" in
  e2e)
    name=${2:-}
    if [ ! -f "$ROOT/test/e2e/$name.js" ] || [[ $name == */* ]] || [ "$name" = harness ]; then
      echo "baton.sh: usage: baton.sh e2e <name>, one of: $(cd "$ROOT/test/e2e" && ls ./*.js | sed 's|^./||; s|\.js$||' | grep -vx harness | paste -sd ' ' -)" >&2
      exit 2
    fi
    [ -d "$BATON_HOME" ] && node "$ROOT/bin/baton.js" stop >/dev/null
    fixture=$(node -e 'const s = require("net").createServer().listen(0, () => { console.log(s.address().port); s.close(); })')
    BATON_HOME=$SCRATCH/e2e FIXTURE_PORT=$fixture node "$ROOT/test/e2e/$name.js"
    ;;
  notified)
    if ! [[ ${2:-2m} =~ ^[1-9][0-9]*[smh]$ ]]; then
      echo "baton.sh: usage: baton.sh notified [<n>s|<n>m|<n>h], such as 2m (got '${2:-}')" >&2
      exit 2
    fi
    /usr/bin/log show --last "${2:-2m}" --style compact --predicate 'process == "usernoted" AND eventMessage CONTAINS "Delivering"' | grep -F 'app:"com.apple.ScriptEditor2"' || {
      echo "baton.sh: no notification delivered in the last ${2:-2m}" >&2
      exit 1
    }
    ;;
  clean)
    for home in "$SCRATCH/home" "$SCRATCH/e2e"; do
      [ -d "$home" ] && BATON_HOME=$home node "$ROOT/bin/baton.js" stop >/dev/null
    done
    for _ in 1 2 3 4 5 6 7 8 9 10; do
      [ -z "$(ours)$(listening)" ] && break
      sleep 0.5
    done
    if [ -n "$(ours)$(listening)" ]; then
      echo "baton.sh: still running after stop; stop these pids yourself:" >&2
      ours >&2
      listening >&2
      exit 1
    fi
    rm -rf "$SCRATCH"
    echo "clean: no process on $SCRATCH, port $PORT free"
    ;;
  *)
    exec node "$ROOT/bin/baton.js" "$@"
    ;;
esac
