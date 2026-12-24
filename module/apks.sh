#!/system/bin/sh
# Keep pending APKs separate from this boot's immutable mount sources.
set -eu
umask 077
base=/data/adb/kagami_mount_lab
downloads=/sdcard/Download
pending=$base/apks
run=$base/run
fail() { echo "$*" >&2; exit 1; }
valid_name() {
    case "$1" in ''|.*|*[!A-Za-z0-9._\ -]*) return 1;; *.apk) return 0;; *) return 1;; esac
}
list() {
    for file in "$1"/*.apk; do
        [ -f "$file" ] && [ ! -L "$file" ] && valid_name "${file##*/}" || continue
        printf '%s\n' "${file##*/}"
    done
}
case "${1:-}" in
    downloads) list "$downloads"; exit 0;;
    pending) list "$pending"; exit 0;;
    add|remove)
        valid_name "${2:-}" || fail "Select a single APK from Downloads."
        [ "${2:-}" != kagami-webui-viewer.apk ] || fail "The WebUI viewer is managed by the module.";;
    prepare) [ "${KSU_LATE_LOAD:-0}" != 1 ] || exit 0;;
    *) exit 2;;
esac
mkdir -p "$pending" "$run"
exec 9>"$base/apks.lock"
if command -v flock >/dev/null 2>&1; then flock -x 0 <&9
else
    for bb in /data/adb/ksu/bin/busybox /data/adb/ap/bin/busybox /data/adb/magisk/busybox; do
        [ ! -x "$bb" ] || break
    done
    "$bb" flock -x 0 <&9 || fail "Cannot lock APK staging."
fi
case "$1" in
    add)
        input=$downloads/$2
        [ -f "$input" ] && [ ! -L "$input" ] || fail "APK unavailable."
        tmp=$(mktemp "$pending/.import.XXXXXX")
        trap 'rm -f "$tmp"' EXIT
        cp "$input" "$tmp"
        header=$(unzip -p "$tmp" AndroidManifest.xml | head -c 4 | od -An -tx1 | tr -d ' \n')
        [ "$header" = 03000800 ] || fail "Expected an Android APK with a binary manifest."
        chmod 0644 "$tmp"
        chcon u:object_r:system_file:s0 "$tmp"
        mv -f "$tmp" "$pending/$2";;
    remove) rm -f "$pending/$2";;
    prepare)
        boot=$(cat /proc/sys/kernel/random/boot_id)
        case "$boot" in ''|*[!0-9a-f-]*) fail "Invalid boot ID";; esac
        root=$run/apk-snapshots
        mkdir -p "$root"
        [ ! -d "$root/$boot" ] || exit 0
        tmp=$(mktemp -d "$root/.prepare.XXXXXX")
        trap 'rm -rf "$tmp"' EXIT
        for file in "$pending"/*.apk; do
            [ -f "$file" ] && [ ! -L "$file" ] || continue
            key=$(printf '%s' "${file##*/}" | sha256sum)
            dir="$tmp/system/app/Kagami-${key%% *}"
            mkdir -p "$dir"
            chmod 0755 "$tmp/system" "$tmp/system/app" "$dir"
            chcon u:object_r:system_file:s0 "$tmp/system" "$tmp/system/app" "$dir"
            ln "$file" "$dir/base.apk"
        done
        mv "$tmp" "$root/$boot"
        for old in "$root"/*; do [ "$old" = "$root/$boot" ] || rm -rf "$old"; done;;
esac
