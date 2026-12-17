#!/system/bin/sh
# SPDX-License-Identifier: MIT
# Export a bounded, redacted support report without modifying settings.
umask 077
ui_events=${1:-}
ui_frames=${2:-}
ui_hitches=${3:-}
ui_kernel=${4:-}
export PATH=/system/bin:/system/xbin
dest=/sdcard/Download
privacy_base=/data/adb/kagami_mount_lab
logging_marker="$privacy_base/diagnostic-logging.enabled"
[ "$(id -u)" = 0 ] || { echo 'Diagnostics require root.' >&2; exit 1; }
logging_enabled() { [ -f "$logging_marker" ] && [ ! -L "$logging_marker" ]; }
logging_state() {
  if logging_enabled; then echo enabled; else echo disabled; fi
}
case "$ui_events" in
  --logging-state) logging_state; exit 0 ;;
  --set-logging)
    case "$ui_frames" in
      enabled)
        if ! logging_enabled; then
          mkdir -p "$privacy_base" && (set -C; : >"$logging_marker") || exit 1
        fi ;;
      disabled) rm -f "$logging_marker" || exit 1 ;;
      *) exit 2 ;;
    esac
    logging_state
    exit 0 ;;
esac
logging_enabled || { echo 'Diagnostic logging is disabled.' >&2; exit 1; }
[ -d "$dest" ] && [ -w "$dest" ] || { echo 'Downloads is not writable.' >&2; exit 1; }
stamp=$(date +%Y%m%d-%H%M%S) || exit 1
tmp=$(mktemp "$dest/.kagami-diagnostics-$stamp-XXXXXX") || exit 1
trap 'rm -f "$tmp"' EXIT
trap 'exit 1' HUP INT TERM
file="$dest/${tmp##*/.}.txt"
collect() {
export PATH=/system/bin:/system/xbin
m=/data/adb/modules/kagami_mount_lab
b="$m/kagamid"
d=/data/adb/kagami_mount_lab
export LC_ALL=C
warn=0; err=0; skip=0
rust_sections=0
note() {
  printf '%s %s\n' "$1" "$2"
  case "$1" in WARN) warn=$((warn+1));; ERROR) err=$((err+1));; SKIP) skip=$((skip+1));; esac
}
bounded() {
  if command -v timeout >/dev/null 2>&1; then timeout 12 "$@"; else "$@"; fi
}
diagnostic_match() (
  helper=${0%/*}/bin/kagami-log-summary
  [ "${KAGAMI_LOG_SUMMARY_ENGINE:-legacy}" = rust ] &&
    [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
    command -v timeout >/dev/null 2>&1 || return 1
  printf '%s\n' "$3" | timeout -k 1 8 "$helper" "$1" "$2" 2>/dev/null
)
value() {
  case "$2" in
    mount_stage_result|mounting_disabled|boot_attempts|max_attempts|percent)
      local matched
      if matched=$(diagnostic_match --diagnostic-value-v1 "$2" "$1"); then
        [ -z "$matched" ] || printf '%s\n' "$matched"
        return 0
      fi ;;
  esac
  printf '%s\n' "$1" | grep -oE "\"$2\"[[:space:]]*:[[:space:]]*(true|false|null|[0-9]+|\"[a-zA-Z0-9_.+-]{1,32}\")" |
    head -n 1 | sed 's/^[^:]*:[[:space:]]*//; s/"//g'
}
number() { case "$1" in ''|*[!0-9]*) return 1;; *) return 0;; esac; }
echo 'Kagami Mount Lab - diagnostic report (read-only)'
date -u '+UTC=%Y-%m-%dT%H:%M:%SZ'
[ "$(id -u)" = 0 ] || { echo 'ERROR: Root access denied'; exit 1; }
[ -x "$b" ] || { echo 'ERROR: Kagami binary not found'; exit 1; }

json_fields() {
  title=$1; keys=$2; shift 2
  printf '\n[%s]\n' "$title"
  local rc matched
  if raw=$(bounded "$b" "$@" 2>/dev/null); then
    case "$title" in
      Module|Recovery|Storage)
        if matched=$(diagnostic_match --diagnostic-fields-v1 "$title" "$raw"); then
          rust_sections=$((rust_sections+1))
          if [ -n "$matched" ]; then printf '%s\n' "$matched"; else note SKIP "${title}_FIELDS_NOT_RECOGNIZED"; fi
          return 0
        fi ;;
    esac
    printf '%s\n' "$raw" |
      grep -oE "\"($keys)\"[[:space:]]*:[[:space:]]*(true|false|null|[0-9]+|\"[a-zA-Z0-9_.+-]{1,32}\")" ||
      note SKIP "${title}_FIELDS_NOT_RECOGNIZED"
  else
    rc=$?
    note ERROR "${title}_READ_FAILED exit=$rc"
    raw=''
  fi
}

printf '[Device]\nAndroid=%s SDK=%s\nKernel=%s\nBoot completed=%s\n' \
  "$(getprop ro.build.version.release)" "$(getprop ro.build.version.sdk)" \
  "$(uname -r)" "$(getprop sys.boot_completed)"
for marker in disable remove; do
  if [ -e "$m/$marker" ]; then echo "module_$marker=yes"; else echo "module_$marker=no"; fi
done

printf '\n[Android system: read-only snapshot]\n'
patch=$(getprop ro.build.version.security_patch)
case "$patch" in
  [0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]) printf 'Security patch=%s\n' "$patch" ;;
  *) echo 'Security patch=unknown' ;;
esac
awk 'NR==1 && $1 ~ /^[0-9]+(\.[0-9]+)?$/ {print "Uptime seconds=" $1}' /proc/uptime
awk '$1 ~ /^(MemTotal:|MemAvailable:|SwapTotal:|SwapFree:)$/ && $2 ~ /^[0-9]+$/ && $3 == "kB" {
  sub(/:$/, "", $1); print $1 "_kB=" $2
}' /proc/meminfo

json_fields Module 'version|versionCode|mount_stage_result|mount_phase' api meta
printf '\n[Boot timings: current boot]\n'
timing=$(printf '%s\n' "$raw" | grep -oE '"boot_timing_ms"[[:space:]]*:[[:space:]]*\{[^{}]{1,128}\}' | head -n 1)
if [ -n "$timing" ]; then
  printf '%s\n' "$timing" | grep -oE '"(apks|hosts|mount|scan)"[[:space:]]*:[[:space:]]*[0-9]{1,10}[[:space:]]*[,}]' |
    sed -E 's/^"([a-z]+)"[[:space:]]*:[[:space:]]*([0-9]+).*$/\1_ms=\2/'
else
  echo 'Boot timing=not recorded'
fi
stage=$(value "$raw" mount_stage_result)
if number "$stage" && [ "$stage" -ne 0 ]; then note ERROR "BOOT_MOUNT_STAGE_EXIT=$stage"; fi
if [ "$stage" = running ] && [ "$(getprop sys.boot_completed)" = 1 ]; then note WARN BOOT_MOUNT_STAGE_STILL_RUNNING; fi
json_fields Recovery 'boot_attempts|max_attempts|mounting_disabled' recovery status
if [ "$(value "$raw" mounting_disabled)" = true ]; then note WARN RECOVERY_PAUSED_MOUNTING; fi
attempts=$(value "$raw" boot_attempts)
limit=$(value "$raw" max_attempts)
if number "$attempts" && number "$limit" && [ "$limit" -gt 0 ] && [ "$attempts" -ge "$limit" ]; then
  note WARN RECOVERY_THRESHOLD_REACHED
fi
json_fields Mounts 'total_mounts|files_mounted|dirs_mounted|unclassified_mounts|tmpfs_mounts|overlayfs_mounts|kasumi_mapped_paths|observed_backends|failed_backends' api system
mounts=$(value "$raw" total_mounts)
overlay=$(value "$raw" overlayfs_mounts)
failed=$(value "$raw" failed_backends)
if number "$mounts" && number "$overlay" && [ "$overlay" -gt "$mounts" ]; then note WARN OVERLAY_COUNT_ABOVE_TOTAL; fi
if number "$failed" && [ "$failed" -gt 0 ]; then note WARN BOOT_BACKEND_REPORTED_FAILURE; fi
json_fields KernelModule 'loaded|builtin|available|autoload|detected_kmi' api lkm
# This is the running module's advertised version, not the Android release or KMI.
lkm_version=''
if [ "$(value "$raw" loaded)" = true ] && [ -r /sys/module/kasumi_next_lkm/version ]; then
  IFS= read -r lkm_version < /sys/module/kasumi_next_lkm/version || :
fi
case "$lkm_version" in
  ''|*[!a-zA-Z0-9._+-]*) echo 'Kernel module version=not reported' ;;
  *) printf 'Kernel module version=%.64s\n' "$lkm_version" ;;
esac
# Read a fixed-size allowlisted identifier, never print arbitrary package text.
package_revision() {
  [ -f "$1" ] && [ ! -L "$1" ] || { echo 'not recorded'; return; }
  head -c 66 "$1" | awk '
    NR == 1 && (length($0) == 40 || length($0) == 64) && $0 ~ /^[a-f0-9]+$/ {sha=$0}
    END {if (NR == 1 && sha != "") print sha; else print "not recorded"}'
}
printf '\n[Build provenance]\n'
printf 'Kagami source commit=%s\n' "$(package_revision "$m/kagami.revision")"
case "$(value "$raw" detected_kmi)" in
  android12-5.10|android13-5.10|android13-5.15|android14-5.15|android14-6.1|android15-6.6|android16-6.12|android17-6.18)
    kmi=$(value "$raw" detected_kmi)
    printf 'Packaged Kasumi source commit for %s=%s\n' "$kmi" "$(package_revision "$m/kasumi/$kmi.revision")" ;;
  *) echo 'Packaged Kasumi source commit=not recorded' ;;
esac
echo 'Package revisions identify bundled sources, not the loaded module or active Rust engines.'
if [ "$(value "$raw" loaded)" = false ] && [ "$(value "$raw" builtin)" != true ] &&
   [ "$(value "$raw" autoload)" = true ] && [ "$(getprop sys.boot_completed)" = 1 ]; then
  note WARN LKM_AUTOLOAD_ON_BUT_NOT_LOADED
fi
webui_report() {
  helper=${0%/*}/bin/kagami-log-summary
  [ "${KAGAMI_LOG_SUMMARY_ENGINE:-legacy}" = rust ] &&
    [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
    command -v timeout >/dev/null 2>&1 || return 1
  webui_report_text=$(printf '%s\n' "$2" | timeout -k 1 8 "$helper" "$1" 2>/dev/null) || return 1
  rust_sections=$((rust_sections+1))
  if [ -n "$webui_report_text" ]; then printf '%s\n' "$webui_report_text"; fi
}
# This section contains the previous WebUI observation, not a new native read.
# Do not copy arbitrary caller text into the support file.
if [ -n "$ui_kernel" ] && [ "${#ui_kernel}" -le 512 ]; then
  if ! webui_report --webui-snapshot-v1 "$ui_kernel"; then
  printf '%s\n' "$ui_kernel" | awk -F'|' '
    function tri(v) { return v ~ /^(true|false|unknown)$/ }
    function num(v, max) { return v == "unknown" || (v ~ /^[0-9]+$/ && length(v) <= 6 && v + 0 <= max) }
    function api(v) { return num(v, 65535) && (v == "unknown" || v + 0 > 0) }
    function stamp(v) {
      return v == "unknown" || (length(v) == 24 && v ~ /^[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9]\.[0-9][0-9][0-9]Z$/)
    }
    NR == 1 && NF == 21 && $1 == "KDIAG1" &&
    $2 ~ /^(checking|stale|unknown|connected|unreachable|mismatch|inactive|load-failed)$/ &&
    $3 ~ /^(unknown|builtin|loaded|not-loaded)$/ && $4 ~ /^(compatible|mismatch|unknown)$/ &&
    $5 ~ /^(current|stale|checking|unknown)$/ && $6 ~ /^(protocol|query|load|none|unknown)$/ &&
    tri($7) && api($8) && api($9) && tri($10) && tri($11) && tri($12) &&
    ($13 == "unknown" || ($13 ~ /^android[0-9]+-[0-9]+\.[0-9]+$/ && length($13) <= 18)) &&
    $14 ~ /^(y|m|n|unknown)$/ && stamp($15) && stamp($16) && num($17, 999999) && num($18, 9999) && num($19, 9999) && num($20, 9999) && num($21, 9999) {
      output = "\n[Kernel Compatibility: WebUI snapshot]\nConnection=" $2 "\nModule state=" $3 "\nProtocol=" $4 "\nReachable=" $7 "\nController API=" $8 "\nKernel API=" $9 "\nLoaded=" $10 "\nBuilt-in=" $11 "\nAutoload=" $12 "\nDetected KMI=" $13 "\nCONFIG_NOMOUNT=" $14
      output = output "\n\n[Controller Diagnostics: WebUI session]\nData freshness=" $5 "\nLast error category=" $6 "\nLast check=" $15 "\nLast successful check=" $16 "\nResponse time (ms)=" $17 "\nConsecutive failures=" $18 "\n\n[Diagnostic Summary: WebUI session]\nConnection errors=" $19 "\nProtocol errors=" $20 "\nConfiguration read errors=" $21
    }
    END { if (NR == 1 && output != "") print output }
  '
  fi
fi
json_fields Storage 'size|used|avail|percent|mode' api storage

pct=$(value "$raw" percent)
if number "$pct" && [ "$pct" -ge 95 ]; then note WARN STORAGE_AT_LEAST_95_PERCENT; fi

printf '\n[Hosts: prepared files only]\n'
run="$d/run"
mode=off
if [ -r "$d/hosts.settings" ]; then IFS= read -r mode < "$d/hosts.settings" || :; fi
case "$mode" in off|kasumi|magic|overlay) printf 'Saved backend=%s\n' "$mode";; *) note WARN HOSTS_UNKNOWN_SAVED_BACKEND;; esac
boot=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null)
marker=''
prepared=''
if [ -r "$run/hosts-ready" ]; then read -r marker prepared < "$run/hosts-ready" || :; fi
if [ -n "$boot" ] && [ "$marker" = "$boot" ]; then
  case "$prepared" in kasumi|magic|overlay) printf 'Prepared backend=%s\n' "$prepared";; *) note WARN HOSTS_UNKNOWN_PREPARED_BACKEND;; esac
  if [ "$mode" != "$prepared" ]; then note INFO HOSTS_SAVED_BACKEND_DIFFERS_FROM_BOOT; fi
  active="$run/hosts-payload/system/etc/hosts"
  stock="$run/hosts.original"
  full="$run/hosts.full"
  hosts_timing="$run/hosts-prepare-times"
  if [ -f "$hosts_timing" ] && [ ! -L "$hosts_timing" ] &&
      [ -f "$full" ] && [ ! -L "$full" ] &&
      hosts_identity=$(stat -c '%i:%s:%Y' "$full"); then
    head -c 256 "$hosts_timing" | awk -v boot="$boot" -v identity="$hosts_identity" '
      function milliseconds(s) { return s ~ /^[0-9]+$/ && length(s) <= 10 }
      NR == 1 && NF == 6 && $1 == boot && $2 == identity &&
          ($3 == "legacy" || $3 == "rust") &&
          milliseconds($4) && milliseconds($5) && milliseconds($6) {
        print "Hosts preparation engine=" $3
        print "Hosts preparation inputs_ms=" $4
        print "Hosts preparation assemble_ms=" $5
        print "Hosts preparation snapshots_ms=" $6
      }
    '
  fi
  if [ ! -r "$active" ] || [ ! -r "$stock" ] || [ ! -r "$full" ] || [ -L "$active" ]; then
    note WARN HOSTS_PREPARED_FILES_MISSING_OR_UNEXPECTED
  elif cmp -s "$active" "$stock" && cmp -s "$active" "$full"; then
    echo 'Payload=stock_and_full_identical'
  elif cmp -s "$active" "$full"; then echo 'Payload=matches_blocklist'
  elif cmp -s "$active" "$stock"; then echo 'Payload=matches_stock'
  else note WARN HOSTS_PAYLOAD_DIFFERS_FROM_BOTH_SNAPSHOTS; fi
elif [ "$mode" != off ]; then note WARN HOSTS_NOT_PREPARED_FOR_CURRENT_BOOT
else echo 'Hosts disabled or not configured'; fi
echo 'Payload comparison does not verify the view seen by apps.'
if feeds=$(bounded sh "$m/hosts-feeds.sh" status 2>/dev/null); then
  printf '%s\n' "$feeds" | awk 'NR==1 {print "Blocked domains=" ($0 ~ /^[0-9]+$/ ? $0 : "unknown")} NR==2 {print "Update interval (h)=" ($0 ~ /^[0-9]+$/ ? $0 : "unknown")} NR>2 && NF {n++; if ($1+0>0) cached++} END {print "Sources=" n+0 "\nCached=" cached+0}'
else note ERROR "HOSTS_FEEDS_READ_FAILED exit=$?"; fi

printf '\n[DNS]\n'
dns=''; link=''
if dns=$(bounded sh "$m/dns.sh" read 2>/dev/null); then
  printf '%s\n' "$dns" | awk 'NR==1 {print "Saved profile=" $1} NR==3 {print "Boot state=" $0}'
else note ERROR "DNS_STATE_READ_FAILED exit=$?"; fi
if link=$(bounded sh "$m/dns.sh" connection 2>/dev/null); then printf 'Rule status=%s\n' "$link"; else note ERROR "DNS_RULES_READ_FAILED exit=$?"; fi
boot_dns=$(printf '%s\n' "$dns" | sed -n '3p')
case "$boot_dns" in
  *'(IPv4)') [ "$link" = "connected $boot_dns" ] || note WARN DNS_BOOT_STATE_AND_RULE_CHECK_DISAGREE;;
  failed*) note ERROR DNS_BOOT_SETUP_FAILED;;
  blocked*) note INFO DNS_BLOCKED_BY_ANDROID_PRIVATE_DNS;;
  pending*) note INFO DNS_BOOT_SETUP_PENDING;;
esac
echo 'Rule check does not prove which resolver handled a query.'

printf '\n[APK staging]\n'
if apks=$(bounded sh "$m/apks.sh" pending 2>/dev/null); then
  printf '%s\n' "$apks" | awk 'NF {n++} END {print "Pending entries=" n+0}'
else note SKIP "APK_PENDING_UNAVAILABLE exit=$?"; fi

printf '\n[Daemon logs: grouped event counts]\n'
for log in daemon.log daemon.log.old; do
  [ -r "$d/$log" ] || { echo "$log: unavailable"; continue; }
  printf '%s (up to 1200 recent lines)\n' "$log"
  helper=${0%/*}/bin/kagami-log-summary
  if [ "${KAGAMI_LOG_SUMMARY_ENGINE:-legacy}" = rust ] &&
     [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
     command -v timeout >/dev/null 2>&1; then
    if summary=$(timeout -k 1 8 "$helper" "$d/$log" 2>/dev/null); then
      rust_sections=$((rust_sections+1))
      printf '%s\n' "$summary"
    else
      note SKIP LOG_SUMMARY_UNAVAILABLE
    fi
    continue
  fi
  tail -n 1200 "$d/$log" | awk '
    /\[INFO\]|\[WARN\]|\[ERROR\]/ {
      sev=($0 ~ /\[ERROR\]/ ? "ERROR" : ($0 ~ /\[WARN\]/ ? "WARN" : "INFO"))
      line=tolower($0)
      area="other"
      if (line ~ /flock|bad file descriptor/) area="file_lock"
      else if (line ~ /hosts/) area="hosts"
      else if (line ~ /dns/) area="dns"
      else if (line ~ /finit_module|\[lkm\]/) area="kernel_module"
      else if (line ~ /bootloop|recovery/) area="recovery"
      else if (line ~ /apk/) area="apk"
      else if (line ~ /mount/) area="mount"
      count[sev " " area]++
      if (sev != "INFO") {
        reason="unspecified"
        if (line ~ /bad file descriptor/) reason="bad_file_descriptor"
        else if (line ~ /permission denied|operation not permitted/) reason="permission_denied"
        else if (line ~ /read.only file system/) reason="read_only_filesystem"
        else if (line ~ /no space left/) reason="no_space"
        else if (line ~ /not found|no such file/) reason="missing_file"
        else if (line ~ /timed out|timeout/) reason="timeout"
        else if (line ~ /resource busy/) reason="busy"
        else if (line ~ /input.output error/) reason="io_error"
        when="-"
        if (match($0, /^early-boot \+[0-9]+[.][0-9]+/)) when=substr($0, RSTART, RLENGTH)
        event[n++%160]=when " " sev " " area " " reason
      }
    }
    END {
      for (key in count) print key "=" count[key]
      print "Recent warning/error sequence (up to 160):"
      for (i=(n>160 ? n-160 : 0); i<n; i++) print event[i%160]
    }'
done
if [ -n "$ui_frames" ] && [ "${#ui_frames}" -le 80 ]; then
  if ! webui_report --webui-timing-v1 "$ui_frames"; then
  printf '%s\n' "$ui_frames" | awk '(NF == 5 || NF == 6) && /^[0-9 ]+$/ {
    print "[WebUI interaction timing — requestAnimationFrame]"
    print "Sampled intervals=" $1
    if ($1 > 0) {
      print "Estimated FPS=" $2
      if (NF == 6) print "Intervals >=20ms=" $6
      print "Intervals >=50ms=" $3
      print "Intervals >=100ms=" $4
      print "Worst interval (ms)=" $5
    }
  }'
  fi
fi
if [ -n "$ui_hitches" ] && [ "${#ui_hitches}" -le 8192 ]; then
  printf '%s\n' "$ui_hitches" | tr '|' '\n' | awk '
    NR <= 30 && (NF == 7 || NF == 8) && $1 ~ /^[0-9]+$/ && $2 ~ /^[0-9]+$/ && $2 >= 50 &&
    $3 ~ /^(status|modules|kasumi|features|hosts|settings)$/ &&
    $4 ~ /^(-|scroll|tab|dialog-open|dialog-close|card-click|card-change)$/ &&
    $6 ~ /^(-|[0-9]+)$/ && $7 ~ /^(-|[0-9]+)$/ {
      if (NF == 8 && $8 !~ /^(-|dialog\.(conflict-warning|ci-welcome|theme|language|config-editor|module-mode|rule-editor|checkpoint-create|rule-remove|clear-logs|hide-remove|recovery-reset|lkm-load|lkm-unload|hidden-paths|partition-add|kmi-override|apk-remove|apk-stage|app-launcher|hosts-schedule|hosts-inspect|hosts-allow|hosts-deny|hosts-sources|dns-editor|checkpoint-restore|module-filter|partition-remove|experimental|workspace-create|workspace-remove|workspace-launch|workspace-fixture)|view\.(about|conflicts|diagnostics|dns|hide|lkm|logs|module|offline-report|partitions|rules|storage|workspaces)|setting\.(kasumi_enabled|enable_stealth|enable_overlay_xattr_hide|enable_mount_hide|enable_maps_spoof|enable_statfs_spoof|enable_selinux_fix|enable_kstat_spoof|enable_merge_dir|enable_managed_hide|enable_rule_bypass|enable_safe_rule_retire|enable_quiesce|enable_process_camo|enable_property_spoof|enable_uname_spoof|enable_cmdline_spoof|enable_whiteout|enable_statx_override|enable_dpath_clean|enable_kernel_debug|debug|verbose|moduledir|work_dir|mirror_dir|mirror_img|mirror_img_size_mb|mountsource|fs_type|mount_backend|overlay_writable|overlayfs_enabled|magic_mount_enabled)|card\.(about-link|apk-management|apk-remove|apk-stage|app-launcher|background|boot-backends|boot-error|boot-protection|brand|check-updates|checkpoint|checkpoint-create|checkpoint-restore|choose-background|clear-logs|config-edit|copy-boot-report|copy-diagnostics|copy-logs|credits|diagnose-export|diagnostic-pause|diagnostics|disclosure|dns-connected|dns-editor|dns-routing|export-diagnostics|feature-engine|feature-visibility|feature-rules|feature-evasion|feature-lifecycle|feature-diagnostics|features-diagnose|feature-list|filesystems|gallery|glass-blur|hide-add|hide-paths|hide-remove|hooks|hosts-allow|hosts-blocking|hosts-deny|hosts-downloads|hosts-hours|hosts-inspect-domain|hosts-live|hosts-live-status|hosts-protocol|hosts-sources|info|kasumi-behavior|kasumi-links|kasumi-status|kasumi-visibility|kmi-edit|language|lkm-actions|lkm-load|lkm-settings|lkm-unload|log-results|log-toolbar|log-type|logging-settings|metric|metrics|module-count|module-detail|module-filter|module-heading|module-info|module-intro|module-mode|module-results|module-rules|module-toolbar|mount-breakdown|mount-settings|mount-summary|mounted-count|mounts|native-diagnostics|obscura-settings|offline-clear|offline-compare|offline-compare-clear|offline-compare-copy|offline-compare-file|offline-compare-import|offline-compare-toggle|offline-comparison-result|offline-copy|offline-file|offline-import|offline-report|offline-summary|offline-toggle|open-about|open-boot-logs|open-telegram|open-view|overview|partition-add|partition-details|partition-remove|partition-scan|paths|preference|preferences|project-links|quick-paths|recovery-reset|refresh|reset-background|retry-mutation|retry-resource|row|rro-report|rule|rule-add|rule-edit|rule-remove|runtime-status|section|setting|storage|system-details|telegram-links|theme|unload-details))$/) next
      n=split($5, names, ",")
      if (n>14) next
      for (i=1;i<=n;i++) if (names[i] !~ /^(-|config|system|modules|storage|lkm|recovery|userRules|rules|meta|logs|conflicts|kasumiConflicts|hosts|dns)$/) next
      if (!header++) print "\n[WebUI slow frames — last 30 visible intervals >=50ms]\nWebView time ms | interval ms | tab | last action | reads completed | LoAF duration ms | LoAF blocking ms | UI class"
      print $1, $2, $3, $4, $5, $6, $7, (NF == 8 ? $8 : "-")
    }'
fi
if [ -n "$ui_events" ] && [ "${#ui_events}" -le 8192 ]; then
  printf '\n[WebUI session — last 100 events]\nUTC time | topic | result | duration_ms (render = JS only)\n'
  if ! webui_report --webui-events-v1 "$ui_events"; then
  printf '%s\n' "$ui_events" | tr '|' '\n' | awk '
    NR <= 100 && NF == 4 && $1 ~ /^[0-9T:Z.-]+$/ &&
    $2 ~ /^(start|status|modules|kasumi|features|hosts|settings|render|config|system|storage|lkm|recovery|userRules|rules|meta|logs|conflicts|kasumiConflicts|dns|write|performance|script|promise|export)$/ &&
    $3 ~ /^(open|ok|error|saved|unknown|applyFailed|unconfirmed|on|off|started|failed|unverified)$/ &&
    $4 ~ /^(-|[0-9]+)$/ { print $1, $2, $3, $4 }'
  fi
fi
printf '\n[Report engines]\nSections parsed by Rust during this export=%s\n' "$rust_sections"
printf '\n[Summary]\nCollector errors=%s\nWarnings=%s\nSkipped checks=%s\n' "$err" "$warn" "$skip"
echo 'Log counts above are historical and not included in current findings.'
echo 'END_OF_REPORT'
}
(collect) > "$tmp" || { echo 'Could not collect diagnostics.' >&2; exit 1; }
[ -s "$tmp" ] || { echo 'Diagnostic report was empty.' >&2; exit 1; }
logging_enabled || { echo 'Diagnostic logging was disabled.' >&2; exit 1; }
mv -n "$tmp" "$file" || exit 1
[ ! -e "$tmp" ] && [ -f "$file" ] || { echo 'Could not save the diagnostic report.' >&2; exit 1; }
printf '%s\n' "$file"
