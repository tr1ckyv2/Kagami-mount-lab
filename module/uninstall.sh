#!/system/bin/sh

MODDIR="${0%/*}"
BASE=/data/adb/kagami_mount_lab

# Never recurse through a bind mount or trust a path from config.json.
check_tree() {
    [ ! -L "$BASE" ] && [ -d "$BASE" ] &&
        [ "$(stat -c %u "$BASE")" = 0 ] &&
        awk -v root="$BASE" '
            NF < 6 || $5 == root || index($5, root "/") == 1 { unsafe=1 }
            END { if (!NR || unsafe) exit 1 }
        ' /proc/self/mountinfo
}

if [ -L "$BASE" ]; then
    rm -f "$BASE" || exit 1
elif [ -e "$BASE" ]; then
    check_tree || { echo "Unsafe Kagami data tree; reboot and retry removal." >&2; exit 1; }
fi

# The daemon is the only persistent Kasumi FD owner. Ask it to unload Kagami's
# packaged LKM first, then stop it even when the LKM is external or built in.
if [ -d "$BASE" ] && [ -x "$MODDIR/kagamid" ]; then
    "$MODDIR/kagamid" lkm unload >/dev/null 2>&1 || true
    "$MODDIR/kagamid" daemon stop >/dev/null 2>&1 || true
fi

if [ -d "$BASE" ]; then
    # Cancel pending retry workers before removing the current boot's DNS rules.
    rm -f "$BASE/dns.profile" || exit 1
    sh "$MODDIR/dns.sh" uninstall || {
        echo "Kagami could not restore DNS settings; retaining data for recovery." >&2
        exit 1
    }
    check_tree || exit 1
    # A checkpoint is module-private data. Do not retain it or traverse symlinks.
    rm -rf "$BASE" || exit 1
fi

# Match the canonical installed target, not the path the manager used to invoke
# uninstall.sh. Never traverse a redirected AP directory or remove a foreign link.
AP=/data/adb/ap
LINK="$AP/bin/kagami_mount_lab"
TARGET=/data/adb/modules/kagami_mount_lab/kagamid
if [ ! -L "$AP" ] && [ ! -L "$AP/bin" ] && [ -L "$LINK" ] &&
   [ "$(readlink "$LINK")" = "$TARGET" ]; then
    rm -f "$LINK" || exit 1
fi
exit 0
