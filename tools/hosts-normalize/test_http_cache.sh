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
elif [ "$1" = --same-feed-v1 ]; then
    printf 'rust compare\n' >> "$TRACE"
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
    same:no)
        printf 'HTTP/2 200\r\nETag: "first"\r\n\r\n' > "$headers"
        printf '# changed feed comment\nFIRST.EXAMPLE\nfirst.example\n' > "$body"
        printf '200:0'
        ;;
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
hash=$(printf '%s' 'https://fixture.invalid/hosts' | sha256sum | cut -d ' ' -f1)
before_payload=$(stat -c '%i:%s:%Y' "$(current)/$hash")
refresh same
grep -Fx 'rust compare' "$TRACE"
grep -Fx 'unchanged unknown' "$(current)/$hash.outcome"
[ "$before_payload" = "$(stat -c '%i:%s:%Y' "$(current)/$hash")" ]
: > "$TRACE"
refresh redirect
[ "$(grep '^curl ' "$TRACE")" = 'curl no If-None-Match: "first"
curl yes none' ]
! find "$(current)" -name '*.validator' | grep -q .
grep -Fx '0.0.0.0 new.example' "$(current)"/[0-9a-f]* | grep -q 'new.example'
[ "$before_payload" != "$(stat -c '%i:%s:%Y' "$(current)/$hash")" ]
before=$(sh "$feed" status health-v3 | tail -n 1)
if refresh timeout; then exit 1; fi
grep -Fx 'rust failure' "$TRACE"
grep -Fx 'failed timeout' "$(current)"/[0-9a-f]*.outcome

# Health v3 retains the last successful check and content timestamp on failure.
status() { sh "$feed" status health-v3 | tail -n 1; }
set -- $(status)
[ "$4:$5" = failed:timeout ]
[ "$1" -gt 0 ] && [ "$2" -ge "$3" ] && [ "$3" -gt 0 ]
[ "$1 $3" = "$(printf "%s\n" "$before" | cut -d " " -f1,3)" ]
[ "$(status)" = "$(KAGAMI_HOSTS_ENGINE=legacy sh "$feed" status health-v3 | tail -n 1)" ]
health_helper="$root/module/bin/kagami-hosts-generation"
cached_generation=$(cat "$cache/current")
cached_payload=$(find "$(current)" -type f ! -name '*.*')
hash=${cached_payload##*/}
bad_work=$(mktemp -d "$cache/.download.XXXXXX")
# Even a well-formed request may not mutate the active generation.
if "$health_helper" record-health "$cache" "$cached_generation" "$hash" "${bad_work##*/}" updated unknown; then
    exit 1
fi
[ "$(status | cut -d ' ' -f4-5)" = 'failed timeout' ]

# The default and all three health layouts remain byte-identical with one
# batch invocation. Uncached sources and configured order are preserved.
mv "$health_helper" "$health_helper.real"
cat > "$health_helper" <<'GEN'
#!/bin/sh
printf 'generation %s\n' "$1" >> "$TRACE"
exec "$0.real" "$@"
GEN
chmod 700 "$health_helper"
printf '%s\n' 'https://fixture.invalid/hosts' 'https://other.invalid/untested' > "$root/module/hosts-sources.txt"
for view in '' health-v1 health-v2 health-v3; do
    : > "$TRACE"
    sh "$feed" status "$view" > "$root/rust-status"
    KAGAMI_HOSTS_ENGINE=legacy sh "$feed" status "$view" > "$root/legacy-status"
    cmp "$root/rust-status" "$root/legacy-status"
    [ "$(cat "$TRACE")" = 'generation read-health-batch' ]
done
: > "$TRACE"
i=0
while [ "$i" -lt 15 ]; do
    printf '%s\n' 'https://other.invalid/untested' >> "$root/module/hosts-sources.txt"
    i=$((i + 1))
done
# An oversized hand-edited list uses the existing row-by-row fallback.
sh "$feed" status health-v3 > "$root/rust-status"
KAGAMI_HOSTS_ENGINE=legacy sh "$feed" status health-v3 > "$root/legacy-status"
cmp "$root/rust-status" "$root/legacy-status"
[ "$(grep -c '^generation read-health$' "$TRACE")" -eq 17 ]
