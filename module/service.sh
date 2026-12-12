#!/system/bin/sh

MODDIR="${0%/*}"
BASE_DIR="/data/adb/kagami_mount_lab"
mkdir -p "$BASE_DIR"
chmod 0755 "$MODDIR/kagamid" 2>/dev/null || true

"$MODDIR/kagamid" daemon start >/dev/null 2>&1 || true

# This is opt-in. The helper returns promptly while Android Settings starts.
if [ -f "$BASE_DIR/dns.profile" ]; then
    /system/bin/sh "$MODDIR/dns.sh" boot >/dev/null 2>&1 || true
fi

exit 0
