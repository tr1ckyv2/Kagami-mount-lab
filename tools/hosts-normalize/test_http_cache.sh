#!/bin/sh
# SPDX-License-Identifier: Apache-2.0
# Run the real Hosts refresh with deterministic curl responses (no network).
set -eu
helper_dir=$(cd "${1:?provide directory containing the built Rust binaries}" && pwd)
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
launcher_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
export PATH="$root:$PATH" KAGAMI_HOSTS_ENGINE=rust
export TRACE="$root/trace" HTTP_HELPER="$helper_dir/kagami-hosts-normalize"

mkdir -p "$root/module/bin"
sed "s|/data/adb/kagami_mount_lab|$root|g" "$launcher_dir/../../module/hosts-feeds.sh" > "$root/module/hosts-feeds.sh"
cp "$helper_dir/kagami-hosts-generation" "$root/module/bin/"
cat > "$root/module/bin/kagami-hosts-normalize" <<'HELPER'
#!/bin/sh
if [ "$1" = --http-cache-v1 ]; then
    printf 'rust %s\n' "$2" >> "$TRACE"
fi
exec "$HTTP_HELPER" "$@"
HELPER
printf '%s\n' 'https://fixture.invalid/hosts' > "$root/module/hosts-sources.txt"
cat > "$root/curl" <<'CURL'
#!/bin/sh
set -eu
redirect=no
condition=none
while [ "$#" -ne 0 ]; do
    case "$1" in
        -D) headers=$2; shift ;;
        -o) body=$2; shift ;;
        -L) redirect=yes ;;
        -H) condition=$2; shift ;;
    esac
    shift
done
printf 'curl %s %s\n' "$redirect" "$condition" >> "$TRACE"
case "$SCENARIO:$redirect" in
    first:yes)
        printf 'HTTP/2 200\r\nETag: "first"\r\n\r\n' > "$headers"
        echo first.example > "$body"
        printf '200:0'
        ;;
    cached:no) printf '304:0' ;;
    redirect:no) printf '302:0' ;;
    redirect:yes)
        printf 'HTTP/2 302\r\nETag: "initial"\r\n\r\nHTTP/2 200\r\nETag: "foreign"\r\n\r\n' > "$headers"
        echo new.example > "$body"
        printf '200:1'
        ;;
    timeout:yes) exit 28 ;;
    *) exit 99 ;;
esac
CURL
chmod 700 "$root/curl" "$root/module/bin/kagami-hosts-normalize"
feed="$root/module/hosts-feeds.sh"
cache="$root/hosts-cache"
refresh() { SCENARIO=$1 sh "$feed" refresh; }
current() { printf '%s/%s\n' "$cache" "$(cat "$cache/current")"; }

refresh first
one=$(stat -c '%i' "$(current)"/[0-9a-f]*.validator)
grep -F 'ETag: "first"' "$(current)"/[0-9a-f]*.validator
grep -Fx 'rust validator' "$TRACE"
: > "$TRACE"
refresh cached
grep -Fx 'rust conditional' "$TRACE"
grep -Fx 'curl no If-None-Match: "first"' "$TRACE"
[ "$(grep -c '^curl ' "$TRACE")" -eq 1 ]
[ "$one" = "$(stat -c '%i' "$(current)"/[0-9a-f]*.validator)" ]
: > "$TRACE"
refresh redirect
[ "$(grep '^curl ' "$TRACE")" = 'curl no If-None-Match: "first"
curl yes none' ]
! find "$(current)" -name '*.validator' | grep -q .
grep -Fx '0.0.0.0 new.example' "$(current)"/[0-9a-f]* | grep -q 'new.example'
if refresh timeout; then exit 1; fi
grep -Fx 'rust failure' "$TRACE"
grep -Fx 'failed timeout' "$(current)"/[0-9a-f]*.outcome
