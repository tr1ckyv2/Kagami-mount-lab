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
    local script="$1" notice="$2"
    if [ ! -f "$BASE_DIR/diagnostic-logging.enabled" ]; then
        /system/bin/sh "$MODDIR/$script" prepare >/dev/null 2>&1
        return
    fi
    # Drain preparation output even if logging is switched off while it runs.
    # Do not keep a log descriptor open for the duration of the script.
    {
        /system/bin/sh "$MODDIR/$script" prepare || printf '%s\n' "$notice"
    } 2>&1 | while IFS= read -r line || [ -n "$line" ]; do
        if [ -f "$BASE_DIR/diagnostic-logging.enabled" ]; then
            printf '%s\n' "$line" >>"$LOG_FILE"
        fi
    done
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
# Opt-in, monotonic measurements; no sampling loop or subprocess per clock read.
boot_clock() {
    local uptime idle seconds fraction
    IFS=' ' read -r uptime idle </proc/uptime || return 1
    seconds=${uptime%.*}
    fraction=${uptime#*.}
    case "$seconds" in ''|*[!0-9]*) return 1 ;; esac
    [ "${#seconds}" -le 8 ] || return 1
    case "$fraction" in [0-9][0-9]) ;; *) return 1 ;; esac
    clock_ticks=$((seconds * 100 + 1$fraction - 100))
}
write_timing() {
    [ -n "$boot_id" ] && [ -f "$BASE_DIR/diagnostic-logging.enabled" ] || return 0
    local tmp
    tmp=$(mktemp "$BASE_DIR/run/mount-times.XXXXXX") || return
    if printf '%s %s %s %s\n' "$boot_id" "$1" "$2" "$3" >"$tmp" &&
        mv -f "$tmp" "$BASE_DIR/run/mount-times"; then
        return
    fi
    rm -f "$tmp"
}
timing=0
rm -f "$BASE_DIR/run/mount-times" "$BASE_DIR/run/module-scan-time"
if [ -f "$BASE_DIR/diagnostic-logging.enabled" ]; then timing=1; fi
record_result running start
if [ -x "$MODDIR/kagamid" ]; then
    set --
    if [ "${KSU_LATE_LOAD:-0}" = "1" ]; then
        set -- --late-load
    fi
    record_phase prepare-apks
    if [ "$timing" = 1 ]; then boot_clock && start=$clock_ticks || timing=0; fi
    prepare_component apks.sh 'APK preparation failed'
    record_phase prepare-hosts
    if [ "$timing" = 1 ]; then boot_clock && after_apks=$clock_ticks || timing=0; fi
    prepare_component hosts.sh 'Built-in hosts preparation skipped'

    record_phase mount-all
    if [ "$timing" = 1 ]; then boot_clock && after_hosts=$clock_ticks || timing=0; fi
    KAGAMI_ALLOW_DAEMON_START=1 "$MODDIR/kagamid" module mount-all "$@" >/dev/null 2>&1
    result=$?
    if [ "$timing" = 1 ] && boot_clock &&
        [ "$start" -le "$after_apks" ] && [ "$after_apks" -le "$after_hosts" ] &&
        [ "$after_hosts" -le "$clock_ticks" ]; then
        write_timing "$(((after_apks - start) * 10))" "$(((after_hosts - after_apks) * 10))" "$(((clock_ticks - after_hosts) * 10))"
    fi
    record_result "$result" mount-finished
else
    record_result 127 controller-missing
fi

# Best-effort: notify KernelSU that module mounting has completed (matches
# other metamodules; harmless if the command is absent).
if [ -x /data/adb/ksud ]; then
    /data/adb/ksud kernel notify-module-mounted >/dev/null 2>&1 || true
fi

exit 0
