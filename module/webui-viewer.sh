#!/system/bin/sh
#
# Stage the Kagami WebUI viewer APK so Kagami mounts it systemlessly through
# Kasumi Next (or OverlayFS) at the next boot, and grant it superuser access so
# the user does not have to add it to the superuser list by hand.
#
# Tries each supported root manager in turn:
# - KernelSU family: write the profile through the driver ioctl, which takes
#   effect immediately and is persisted by the kernel.
# - KernelSU-Next: `ksud profile set` with a root profile.
# - KazeSU / SukiSU: `ksud temporary-root apply` with the manager UID.
# - Magisk: allow policy in the Magisk database.
# - KernelSU builds without the ioctl helper: append a root profile to the
#   allowlist file; the kernel reads it at the next boot.

VIEWER_PACKAGE="com.kagami.webui.viewer"
PACKAGES="/data/system/packages.list"
KSU_ALLOWLIST="/data/adb/ksu/.allowlist"
MANAGER_CACHE="/data/adb/kagami_mount_lab/webui-viewer.manager"
case "$0" in
    */*) MODULE_DIR="${0%/*}" ;;
    *) MODULE_DIR="/data/adb/modules/kagami_mount_lab" ;;
esac
KSU_GRANT="$MODULE_DIR/ksu-grant"
VIEWER_APK="$MODULE_DIR/kagami-webui-viewer.apk"
PENDING_APK="/data/adb/kagami_mount_lab/apks/kagami-webui-viewer.apk"

viewer_uid_from_packages() {
    awk -v name="$VIEWER_PACKAGE" '$1 == name { print $2; exit }' "$PACKAGES" 2>/dev/null
}

# Stage the bundled viewer APK for the next boot's systemless APK mount.
stage_viewer_apk() {
    [ -f "$VIEWER_APK" ] || return 0
    mkdir -p "${PENDING_APK%/*}" 2>/dev/null || return 0
    if [ -f "$PENDING_APK" ] && cmp -s "$VIEWER_APK" "$PENDING_APK"; then return 0; fi
    temp="$PENDING_APK.tmp.$$"
    cp "$VIEWER_APK" "$temp" 2>/dev/null || { rm -f "$temp"; return 0; }
    chmod 0644 "$temp" 2>/dev/null
    chcon u:object_r:system_file:s0 "$temp" 2>/dev/null
    mv -f "$temp" "$PENDING_APK" 2>/dev/null || rm -f "$temp"
}

# Fallback for devices where no systemless APK mount is available. Update a
# fallback-installed viewer when the module ships a newer APK; a systemlessly
# mounted viewer is updated by the staged APK on the next boot instead.
install_viewer_apk() {
    [ -f "$VIEWER_APK" ] || return 0
    [ -x /system/bin/pm ] || return 0
    installed=$(/system/bin/dumpsys package "$VIEWER_PACKAGE" 2>/dev/null \
        | sed -n 's/^[[:space:]]*codePath=//p' | head -n 1)
    case "$installed" in
        /data/app/*)
            [ -f "$installed" ] && cmp -s "$VIEWER_APK" "$installed" && return 0 ;;
        '') ;;
        *) return 0 ;;
    esac
    staged="/data/local/tmp/kagami-webui-viewer.apk"
    cp "$VIEWER_APK" "$staged" 2>/dev/null || return 0
    chmod 0644 "$staged" 2>/dev/null
    chcon u:object_r:shell_data_file:s0 "$staged" 2>/dev/null
    /system/bin/pm install -r -g --user 0 "$staged" >/dev/null 2>&1 || true
    rm -f "$staged"
}

stage_viewer_apk
[ -r "$PACKAGES" ] || exit 0
if [ "${1:-}" = "boot" ]; then
    install_viewer_apk
fi
viewer_uid="$(viewer_uid_from_packages)"
case "$viewer_uid" in
    ''|*[!0-9]*) exit 0 ;;
esac
[ "$viewer_uid" -ge 10000 ] || exit 0
if [ "${1:-}" = "boot" ]; then
    # Keep the viewer out of Settings and the app list until its action opens it.
    /system/bin/pm hide "$VIEWER_PACKAGE" >/dev/null 2>&1 || true
fi

ksud=""
for candidate in /data/adb/ksud /data/adb/ksu/bin/ksud; do
    if [ -x "$candidate" ]; then
        ksud="$candidate"
        break
    fi
done

# KernelSU-Next: root may set an app profile directly.
grant_kernelsu_next() {
    [ -n "$ksud" ] || return 1
    "$ksud" profile set --help >/dev/null 2>&1 || return 1
    next_profile="$(printf '{"key":"%s","uid":%s,"allow_su":true,"root":{"use_default":true,"uid":0,"gid":0,"groups":[],"capabilities":[],"selinux_domain":"u:r:ksu:s0","namespace":"inherited","flags":[]}}' "$VIEWER_PACKAGE" "$viewer_uid")"
    printf '%s\n' "$next_profile" | "$ksud" profile set - >/dev/null 2>&1
}

# KazeSU and SukiSU: only the manager UID may change app profiles, so call the
# profile writer with that UID after finding it in the kernel log.
manager_uid_from_text() {
    sed -n -e 's/.*signature manager registered: appid=\([0-9][0-9]*\).*/\1/p' \
           -e 's/.*Crowning manager: uid=\([0-9][0-9]*\).*/\1/p' | tail -n 1
}

cache_manager_uid() {
    case "$1" in
        ''|*[!0-9]*) return 1 ;;
    esac
    mkdir -p /data/adb/kagami_mount_lab 2>/dev/null
    printf '%s\n' "$1" > "$MANAGER_CACHE" 2>/dev/null
}

cached_manager_uid() {
    cached="$(cat "$MANAGER_CACHE" 2>/dev/null)"
    case "$cached" in
        ''|*[!0-9]*) return 1 ;;
    esac
    printf '%s\n' "$cached"
}

logged_manager_uid() {
    manager_uid="$(/system/bin/dmesg 2>/dev/null | manager_uid_from_text)"
    if [ -z "$manager_uid" ]; then
        manager_uid="$(dmesg 2>/dev/null | manager_uid_from_text)"
    fi
    if [ -z "$manager_uid" ] && [ -r /data/adb/ksu/log/dmesg.log ]; then
        manager_uid="$(tail -n 4000 /data/adb/ksu/log/dmesg.log 2>/dev/null | manager_uid_from_text)"
    fi
    [ -n "$manager_uid" ] || return 1
    printf '%s\n' "$manager_uid"
}

# Manager UID guesses, cache first, then the kernel log, without duplicates.
manager_uid_candidates() {
    seen=" "
    for uid in "$(cached_manager_uid 2>/dev/null)" "$(logged_manager_uid 2>/dev/null)"; do
        case "$uid" in
            ''|*[!0-9]*) continue ;;
        esac
        case "$seen" in
            *" $uid "*) continue ;;
        esac
        seen="$seen$uid "
        printf '%s\n' "$uid"
    done
}

# KernelSU driver: write the app profile through the KSU_IOCTL_SET_APP_PROFILE
# command. It is immediate on official KernelSU and forks. Some forks return
# no manager app ID from the driver, so retry with the cached or log UID.
grant_ksu_ioctl() {
    [ -x "$KSU_GRANT" ] || return 1
    [ -d /data/adb/ksu ] || [ -n "$ksud" ] || [ -d /data/adb/ap ] || return 1
    if "$KSU_GRANT" "$viewer_uid" "$VIEWER_PACKAGE" >/dev/null 2>&1; then
        return 0
    fi
    for manager_uid in $(manager_uid_candidates); do
        if "$KSU_GRANT" "$viewer_uid" "$VIEWER_PACKAGE" "$manager_uid" >/dev/null 2>&1; then
            cache_manager_uid "$manager_uid"
            return 0
        fi
    done
    return 1
}

grant_manager_profile() {
    [ -n "$ksud" ] || return 1
    "$ksud" temporary-root apply --help >/dev/null 2>&1 || return 1
    # KernelSU skips module unmounting for any app with allowSu=true. The CLI
    # JSON has no default values, so every field is still required.
    profile="$(printf '{"name":"%s","currentUid":%s,"allowSu":true,"rootUseDefault":true,"rootTemplate":null,"uid":0,"gid":0,"groups":[],"capabilities":[],"context":"u:r:ksu:s0","namespace":0,"nonRootUseDefault":false,"umountModules":false,"flags":0}' "$VIEWER_PACKAGE" "$viewer_uid")"

    try_manager() {
        [ -n "$1" ] || return 1
        "$ksud" temporary-root apply "$1" permanent false "$profile" >/dev/null 2>&1
    }

    for manager_uid in $(manager_uid_candidates); do
        if try_manager "$manager_uid"; then
            cache_manager_uid "$manager_uid"
            return 0
        fi
    done

    for uid in $(awk -v viewer="$viewer_uid" '$2 >= 10000 && $2 < 20000 && $2 != viewer { print $2 }' "$PACKAGES" 2>/dev/null | sort -u); do
        if try_manager "$uid"; then
            cache_manager_uid "$uid"
            return 0
        fi
    done
    return 1
}

# Magisk: root grants live in the policies table of /data/adb/magisk.db.
grant_magisk() {
    [ -f /data/adb/magisk.db ] || return 1
    magisk=""
    for candidate in "$(command -v magisk 2>/dev/null)" "$MAGISKTMP/magisk" \
        /data/adb/magisk/magisk /data/adb/magisk/magisk64 /data/adb/magisk/magisk32 \
        /system/bin/magisk /sbin/magisk /debug_ramdisk/magisk; do
        if [ -n "$candidate" ] && [ -x "$candidate" ]; then
            magisk="$candidate"
            break
        fi
    done
    [ -n "$magisk" ] || return 1
    "$magisk" --sqlite "INSERT OR REPLACE INTO policies (uid, policy, until, logging, notification) VALUES ($viewer_uid, 2, 0, 1, 1);" >/dev/null 2>&1 || return 1
    # Keep the viewer out of the DenyList so Magisk never unmounts modules for it.
    "$magisk" --denylist rm "$VIEWER_PACKAGE" >/dev/null 2>&1 || true
    result="$("$magisk" --sqlite "SELECT policy FROM policies WHERE uid = $viewer_uid;" 2>/dev/null)"
    case "$result" in
        *policy=2*) return 0 ;;
    esac
    return 1
}

# KernelSU family without the ioctl helper: add an allow_su profile to the
# binary allowlist file. The kernel reads this file at boot, before module
# scripts run, so this fallback starts on the next boot.
grant_ksu_allowlist() {
    [ -d /data/adb/ksu ] || [ -n "$ksud" ] || return 1
    file="$KSU_ALLOWLIST"
    if [ -f "$file" ]; then
        magic="$(od -An -tx1 -N8 "$file" 2>/dev/null | tr -d ' \n')"
        [ "$magic" = "55534b7f04000000" ] || return 1
        size="$(stat -c %s "$file" 2>/dev/null)"
        case "$size" in
            ''|*[!0-9]*) return 1 ;;
        esac
        [ "$size" -ge 8 ] || return 1
        [ $(( (size - 8) % 784 )) -eq 0 ] || return 1
        count=$(( (size - 8) / 784 ))
        index=0
        while [ "$index" -lt "$count" ]; do
            base=$(( 8 + index * 784 ))
            entry_uid="$(od -An -tu4 -j $((base + 260)) -N4 "$file" 2>/dev/null | tr -d ' \n')"
            entry_allow="$(od -An -tu1 -j $((base + 264)) -N1 "$file" 2>/dev/null | tr -d ' \n')"
            if [ "$entry_uid" = "$viewer_uid" ] && [ "$entry_allow" = "1" ]; then
                return 0
            fi
            index=$((index + 1))
        done
    fi

    entry="/data/adb/ksu/.kagami-viewer-entry.$$"
    dd if=/dev/zero of="$entry" bs=784 count=1 2>/dev/null || return 1
    printf '\004\000\000\000' | dd of="$entry" bs=1 seek=0 conv=notrunc 2>/dev/null || { rm -f "$entry"; return 1; }
    printf '%s' "$VIEWER_PACKAGE" | dd of="$entry" bs=1 seek=4 conv=notrunc 2>/dev/null || { rm -f "$entry"; return 1; }
    b0=$((viewer_uid & 255))
    b1=$(((viewer_uid >> 8) & 255))
    b2=$(((viewer_uid >> 16) & 255))
    b3=$(((viewer_uid >> 24) & 255))
    uid_bytes="\\$(printf '%03o' "$b0")\\$(printf '%03o' "$b1")\\$(printf '%03o' "$b2")\\$(printf '%03o' "$b3")"
    printf "$uid_bytes" | dd of="$entry" bs=1 seek=260 conv=notrunc 2>/dev/null || { rm -f "$entry"; return 1; }
    printf '\001' | dd of="$entry" bs=1 seek=264 conv=notrunc 2>/dev/null || { rm -f "$entry"; return 1; }
    printf '\001' | dd of="$entry" bs=1 seek=272 conv=notrunc 2>/dev/null || { rm -f "$entry"; return 1; }
    printf 'u:r:ksu:s0' | dd of="$entry" bs=1 seek=704 conv=notrunc 2>/dev/null || { rm -f "$entry"; return 1; }

    if [ ! -f "$file" ]; then
        printf '\125\123\113\177\004\000\000\000' > "$file" 2>/dev/null || { rm -f "$entry"; return 1; }
    fi
    if cat "$entry" >> "$file" 2>/dev/null; then
        rm -f "$entry"
        return 0
    fi
    rm -f "$entry"
    return 1
}

if grant_ksu_ioctl; then
    exit 0
fi
if grant_kernelsu_next; then
    exit 0
fi
if grant_manager_profile; then
    exit 0
fi
if grant_magisk; then
    exit 0
fi
grant_ksu_allowlist || true
exit 0
