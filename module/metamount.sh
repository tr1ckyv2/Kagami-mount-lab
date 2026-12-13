#!/system/bin/sh
#
# Kagami metamodule — mount hook.
#
# KernelSU runs this after module initialization scripts and system.prop in
# both normal boot and late-load mode. Mounts use the "KSU" source so KernelSU
# can track, unload and hide them.

MODDIR="${0%/*}"
BASE_DIR="/data/adb/kagami_mount_lab"
LOG_FILE="$BASE_DIR/daemon.log"

mkdir -p "$BASE_DIR" "$BASE_DIR/run"
# Keep daemon.log scoped to this boot's mount attempt. Android normally has not
# synchronized wall-clock time at post-fs-data; kagamid labels those lines as
# early-boot instead of inventing a 1970 date.
if [ -f "$BASE_DIR/diagnostic-logging.enabled" ]; then
    : >"$LOG_FILE"
fi
prepare_component() {
    local script="$1" notice="$2" target=/dev/null
    if [ -f "$BASE_DIR/diagnostic-logging.enabled" ]; then target="$LOG_FILE"; fi
    /system/bin/sh "$MODDIR/$script" prepare >>"$target" 2>&1 || {
        [ -f "$BASE_DIR/diagnostic-logging.enabled" ] && printf '%s\n' "$notice" >>"$LOG_FILE"
    }
}
chmod 0755 "$MODDIR/kagamid" 2>/dev/null || true

boot_id=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)
record_result() {
    [ -n "$boot_id" ] || return
    local tmp phase=""
    if [ -f "$BASE_DIR/diagnostic-logging.enabled" ]; then phase=${2:-}; fi
    tmp=$(mktemp "$BASE_DIR/run/mount-stage.XXXXXX") || return
    if { if [ -n "$phase" ]; then printf '%s %s %s\n' "$boot_id" "$1" "$phase"
         else printf '%s %s\n' "$boot_id" "$1"; fi; } >"$tmp" &&
        mv -f "$tmp" "$BASE_DIR/run/mount-stage"; then
        return
    fi
    rm -f "$tmp"
}
record_phase() {
    [ ! -f "$BASE_DIR/diagnostic-logging.enabled" ] || record_result running "$1"
}
record_result running start
if [ -x "$MODDIR/kagamid" ]; then
    set --
    if [ "${KSU_LATE_LOAD:-0}" = "1" ]; then
        set -- --late-load
    fi
    record_phase prepare-apks
    prepare_component apks.sh 'APK preparation failed'
    record_phase prepare-hosts
    prepare_component hosts.sh 'Built-in hosts preparation skipped'

    record_phase mount-all
    KAGAMI_ALLOW_DAEMON_START=1 "$MODDIR/kagamid" module mount-all "$@" >/dev/null 2>&1
    record_result "$?" mount-finished
else
    record_result 127 controller-missing
fi

# Best-effort: notify KernelSU that module mounting has completed (matches
# other metamodules; harmless if the command is absent).
if [ -x /data/adb/ksud ]; then
    /data/adb/ksud kernel notify-module-mounted >/dev/null 2>&1 || true
fi

exit 0
