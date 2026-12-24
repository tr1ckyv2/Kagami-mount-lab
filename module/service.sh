#!/system/bin/sh

MODDIR="${0%/*}"
BASE_DIR="/data/adb/kagami_mount_lab"
mkdir -p "$BASE_DIR"
chmod 0755 "$MODDIR/kagamid" 2>/dev/null || true

"$MODDIR/kagamid" daemon start >/dev/null 2>&1 || true
sh "$MODDIR/webui-viewer.sh" boot >/dev/null 2>&1 || true

# This is opt-in. The helper returns promptly while Android Settings starts.
if [ -f "$BASE_DIR/dns.profile" ]; then
    /system/bin/sh "$MODDIR/dns.sh" boot >/dev/null 2>&1 || true
fi

# Kasumi Next 77d92f8 - Hiding & Evasion Stealth Profile
# Only activate if the kernel supports the evasion features
if [ -f "$BASE_DIR/stealth.profile" ]; then
    "$MODDIR/kagamid" evasion apply "$BASE_DIR/stealth.profile" >/dev/null 2>&1 || echo "kagami: evasion apply failed" >&2
fi

exit 0