#!/bin/sh
# SPDX-License-Identifier: MIT
set -eu
helpers=$(cd "${1:?provide directory containing the Rust binaries}" && pwd)
root=$(mktemp -d)
cleanup() {
    [ -z "${pid:-}" ] || kill "$pid" 2>/dev/null || :
    rm -rf "$root"
}
trap cleanup EXIT
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
base=$root/state
module=$root/module
mkdir -p "$base" "$module/bin"
cp "$helpers/kagami-hosts-generation" "$module/bin/"
sed "s|/data/adb/kagami_mount_lab|$base|g" "$here/../../module/hosts-feeds.sh" > "$module/hosts-feeds.sh"
# Keep the real worker dispatch. Stub only the scheduled refresh branch.
sed -i '/^    refresh|retry)/a\        : > "$base/worker-entered"; while [ ! -e "$base/worker-release" ]; do sleep 0.02; done\n        : > "${0%/*}/disable"; exit 0' "$module/hosts-feeds.sh"
printf '6\n' > "$base/hosts.hours"
# The saved backend is the first line; a valid manual list can be much
# longer than the small single-value files read by the scheduler.
{
    printf 'overlay\n'
    n=0
    while [ "$n" -lt 300 ]; do
        printf '0.0.0.0 manual-%s.fixture.invalid\n' "$n"
        n=$((n+1))
    done
} > "$base/hosts.settings"
printf '0\n' > "$base/hosts.attempt"
export KAGAMI_HOSTS_ENGINE=rust
sh "$module/hosts-feeds.sh" worker &
pid=$!
i=0
while [ ! -e "$base/worker-entered" ]; do
    i=$((i+1))
    [ "$i" -lt 100 ] || exit 1
    sleep 0.02
done
# The second worker returns while the first still owns its lock and runs a refresh.
timeout 2 sh "$module/hosts-feeds.sh" worker
kill -0 "$pid"
! flock -x -n "$base/hosts.worker.lock" true
: > "$base/worker-release"
timeout 2 sh -c 'while kill -0 "$1" 2>/dev/null; do sleep 0.02; done' sh "$pid"
wait "$pid"
pid=''
flock -x -n "$base/hosts.worker.lock" true
rm "$base/worker-entered"
timeout 2 sh "$module/hosts-feeds.sh" worker
[ ! -e "$base/worker-entered" ]
