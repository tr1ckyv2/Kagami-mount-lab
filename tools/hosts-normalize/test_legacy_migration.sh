#!/bin/sh
# SPDX-License-Identifier: MIT
set -eu
helpers=$(cd "${1:?provide directory containing the Rust binaries}" && pwd)
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
here=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
module=$root/module
cache=$root/hosts-cache
mkdir -p "$module/bin" "$cache"
cp "$helpers/kagami-hosts-generation" "$helpers/kagami-hosts-normalize" "$module/bin/"
sed "s|/data/adb/kagami_mount_lab|$root|g" "$here/../../module/hosts-feeds.sh" > "$module/hosts-feeds.sh"
url=https://legacy.invalid/hosts
other=https://other.invalid/hosts
printf '%s\n' "$url" "$other" > "$module/hosts-sources.txt"
hash=$(printf %s "$url" | sha256sum | cut -d ' ' -f1)
legacy=$cache/$hash
printf '0.0.0.0 z.example\n0.0.0.0 a.example\n' > "$legacy"
identity=$(stat -c '%i:%s:%Y' "$legacy")
printf '%s\nETag: "legacy"\n' "$identity" > "$legacy.validator"
cat > "$root/curl" <<'CURL'
#!/bin/sh
set -eu
while [ "$#" -gt 0 ]; do
    case "$1" in
        -D) headers=$2; shift ;;
        -o) body=$2; shift ;;
        -H) echo 'Unexpected conditional request before migration' >&2; exit 99 ;;
        https://legacy.invalid/hosts) type=legacy ;;
        https://other.invalid/hosts) type=other ;;
    esac
    shift
done
case "$type:$SCENARIO" in
    other:partial) exit 28 ;;
    legacy:*) printf 'z.example\na.example\n' > "$body" ;;
    other:*) printf 'b.example\n' > "$body" ;;
esac
printf 'HTTP/2 200\r\nETag: "new"\r\n\r\n' > "$headers"
printf '200:0'
CURL
chmod 700 "$root/curl"
export PATH="$root:$PATH" KAGAMI_HOSTS_ENGINE=rust
feed=$module/hosts-feeds.sh
sh "$feed" append > "$root/before"
[ "$(head -n 1 "$root/before")" = '0.0.0.0 a.example' ]
[ "$(stat -c '%i:%s:%Y' "$legacy")" = "$identity" ]
! test -e "$legacy.sorted"
if SCENARIO=partial sh "$feed" refresh 2>"$root/failure"; then exit 1; fi
grep -F 'Keeping the old Hosts cache' "$root/failure"
! test -e "$cache/current"
! test -e "$legacy.sorted"
sh "$feed" append > "$root/after"
cmp "$root/before" "$root/after"
[ "$(stat -c '%i:%s:%Y' "$legacy")" = "$identity" ]
SCENARIO=success sh "$feed" refresh
IFS= read -r generation < "$cache/current"
test -f "$cache/$generation/$hash.sorted"
sh "$feed" append > "$root/after"
printf '0.0.0.0 a.example\n0.0.0.0 b.example\n0.0.0.0 z.example\n' > "$root/expected"
cmp "$root/expected" "$root/after"
[ "$(stat -c '%i:%s:%Y' "$legacy")" = "$identity" ]
