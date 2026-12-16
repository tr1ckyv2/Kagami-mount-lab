#!/system/bin/sh
# SPDX-License-Identifier: MIT
# Store only two appearance flags independently of Android WebView storage.
export PATH=/system/bin:/system/xbin
umask 077
base=/data/adb/kagami_mount_lab
prefs="$base/webui-appearance"
[ "$(id -u)" = 0 ] || exit 1
[ ! -L "$base" ] && [ ! -L "$prefs" ] || exit 1

read_flag() {
    file="$prefs/$1"
    if [ -f "$file" ] && [ ! -L "$file" ]; then
        # Preference files are intentionally tiny; do not source their contents.
        value=$(head -c 8 "$file") || return 1
        case "$value" in
            on)  printf true; return ;;
            off) printf false; return ;;
        esac
    fi
    printf null
}
case "${1:-}" in
    get)
        [ "$#" = 1 ] || exit 2
        performance=$(read_flag performance) || exit 1
        motion=$(read_flag motion) || exit 1
        printf '{"performance":%s,"motion":%s}\n' "$performance" "$motion"
        ;;
    set)
        [ "$#" = 3 ] || exit 2
        case "$2" in performance|motion) ;; *) exit 2 ;; esac
        case "$3" in on|off) ;; *) exit 2 ;; esac
        mkdir -p "$prefs" || exit 1
        [ ! -L "$prefs/$2" ] && [ ! -d "$prefs/$2" ] || exit 1
        temp=$(mktemp "$prefs/.appearance.XXXXXX") || exit 1
        trap 'rm -f "$temp"' EXIT
        trap 'exit 1' HUP INT TERM
        printf '%s\n' "$3" > "$temp" && mv -f "$temp" "$prefs/$2" || exit 1
        printf '%s\n' "$3"
        ;;
    *) exit 2 ;;
esac
