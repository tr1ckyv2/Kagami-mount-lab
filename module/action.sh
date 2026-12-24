#!/system/bin/sh

MODDIR="${0%/*}"
"$MODDIR/kagamid" daemon status 2>/dev/null || true
"$MODDIR/kagamid" api system 2>/dev/null || true
sh "$MODDIR/webui-viewer.sh" >/dev/null 2>&1 || true

pkg="com.kagami.webui.viewer"
viewer_uid=$(awk -v name="$pkg" '$1 == name { print $2; exit }' /data/system/packages.list 2>/dev/null)
case "$viewer_uid" in
    ''|*[!0-9]*)
        echo "Kagami WebUI is staged and will be mounted after reboot."
        exit 1 ;;
esac

if [ -x "$MODDIR/kagamid" ]; then
    policy=$("$MODDIR/kagamid" api policy-check "$viewer_uid" 2>/dev/null)
    case "$policy" in
        *'"scope":"view"'*) ;;
        *'"ok":true'*)
            owner=$(printf '%s' "$policy" | sed -n 's/.*"owner":"\([^"]*\)".*/\1/p')
            echo "Kagami WebUI cannot read its mounted files under the current Kasumi policy (owner=${owner:-unknown})."
            echo "Set the Kasumi app concealment policy to Auto and reboot, then run this action again."
            exit 1 ;;
    esac
fi

/system/bin/pm unhide "$pkg" >/dev/null 2>&1 || true
/system/bin/am force-stop "$pkg" >/dev/null 2>&1 || true
/system/bin/logcat -c 2>/dev/null || true
start=$(/system/bin/am start -W --user 0 -n "$pkg/.MainActivity" 2>&1)
echo "$start" | grep -q "Status: ok" || {
    /system/bin/pm hide "$pkg" >/dev/null 2>&1 || true
    echo "Kagami WebUI could not be opened."
    echo "$start"
    exit 1
}

attempt=0
while [ "$attempt" -lt 20 ]; do
    if /system/bin/logcat -d -s KAGAMI_WEBUI_VIEWER 2>/dev/null | grep -q "START http://127.0.0.1/index.html"; then
        echo "Kagami WebUI opened."
        exit 0
    fi
    sleep 1
    attempt=$((attempt + 1))
done
/system/bin/pm hide "$pkg" >/dev/null 2>&1 || true
echo "Kagami WebUI did not confirm the new page (check superuser access and reboot after an update)."
exit 1
