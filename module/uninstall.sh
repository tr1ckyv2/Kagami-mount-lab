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

for LINK in /data/adb/ap/bin/kagami_mount_lab; do
    if [ "$(readlink "$LINK" 2>/dev/null)" = "$MODDIR/kagamid" ]; then
        rm -f "$LINK"
    fi
done
[ -d "$BASE" ] || exit 0
# Cancel pending retry workers before removing the current boot's DNS rules.
rm -f "$BASE/dns.profile" || exit 1
sh "$MODDIR/dns.sh" uninstall || {
    echo "Kagami could not restore DNS settings; retaining data for recovery." >&2
    exit 1
}
check_tree || exit 1
# Leave the manual backup in place so reinstall can inspect it without importing it.
checkpoint="$BASE/config.json.checkpoint"
for entry in "$BASE"/* "$BASE"/.[!.]* "$BASE"/..?*; do
    if [ "$entry" = "$checkpoint" ] && [ ! -L "$entry" ] && [ -f "$entry" ]; then
        continue
    fi
    rm -rf "$entry" || exit 1
done
if [ ! -f "$checkpoint" ]; then rmdir "$BASE" || exit 1; fi
