#!/bin/sh
# Test of the installed RPM: smack checks a minimal cluster, and smack edit starts on it, serves the
# UI and answers the API.
#
# Usage: packaging/test-installed.sh [command]   (default: /usr/bin/smack)

set -eu
cmd=${1:-/usr/bin/smack}

work=$(mktemp -d)
pid=
cleanup() { [ -z "$pid" ] || kill "$pid" 2>/dev/null || true; rm -rf "$work"; }
trap cleanup EXIT

cluster=$work/demo
mkdir -p "$cluster" "$work/schemas"
printf 'port = 8080;\nplugins: {};\nengines: {};\n' > "$cluster/backend.conf"
# nothing refers to it: an unreferenced-file finding that needs no schemas
printf 'x = 1;\n' > "$cluster/extra.conf"

fail() { echo "FAIL: $*"; cat "$work/log" 2>/dev/null || true; exit 1; }

"$cmd" --help | grep -q 'Usage: smack' || fail "$cmd --help"
"$cmd" --schemas "$work/schemas" "$cluster" > "$work/log" 2>&1 || fail "$cmd check"
grep -q 'error(s)' "$work/log" || fail "$cmd check printed no summary"
echo "OK: $cmd check"

"$cmd" edit --schemas "$work/schemas" --port 0 "$cluster" > "$work/log" 2>&1 &
pid=$!
url=
for _ in $(seq 120); do
    url=$(grep -o 'http://127\.0\.0\.1:[0-9]*/#token=[A-Za-z0-9_-]*' "$work/log" | head -1 || true)
    [ -z "$url" ] || break
    kill -0 "$pid" 2>/dev/null || fail "$cmd edit exited"
    sleep 0.5
done
[ -n "$url" ] || fail "$cmd edit printed no URL"
base=${url%%/#token=*}
token=${url##*token=}
curl -sf "$base/" | grep -q '<div id="root">' || fail "$cmd edit: no UI at $base/"
curl -sf -H "x-editor-token: $token" "$base/api/findings" | grep -q '"rule":"unreferenced-file"' || fail "$cmd edit: /api/findings does not report the unreferenced file"
[ "$(curl -s -o /dev/null -w '%{http_code}' "$base/api/findings")" = 401 ] || fail "$cmd edit: /api/findings answers without the token"
kill "$pid"; wait "$pid" 2>/dev/null || true; pid=
echo "OK: $cmd edit"
