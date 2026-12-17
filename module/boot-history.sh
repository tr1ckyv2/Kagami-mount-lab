#!/system/bin/sh
# Bounded, local inventory of successful boot observations. Never mounts,
# changes settings, or reads package payloads.
set -eu
umask 077
export LC_ALL=C
base=/data/adb/kagami_mount_lab
modules=/data/adb/modules
bootfile=/proc/sys/kernel/random/boot_id
record=$base/boot-inventory.v1
boot=$(cat "$bootfile")
case "$boot" in ''|*[!a-f0-9-]*) exit 1 ;; esac
[ "${#boot}" -eq 36 ] || exit 1

helper=${0%/*}/bin/kagami-boot-inventory
if [ "${KAGAMI_BOOT_INVENTORY_ENGINE:-legacy}" = rust ] &&
    [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
    command -v timeout >/dev/null 2>&1; then
    exec timeout -k 1 8 "$helper" "${1:-}" "$base" "$modules" "$boot"
fi

scan() {
    [ -d "$modules" ] && [ ! -L "$modules" ] && [ -r "$modules" ] && [ -x "$modules" ] || return 1
    count=0
    for dir in "$modules"/*; do
        [ -d "$dir" ] || continue
        [ ! -L "$dir" ] || continue
        id=${dir##*/}
        case "$id" in ''|[!A-Za-z0-9]*|*[!A-Za-z0-9_.-]*) continue ;; esac
        [ "${#id}" -le 128 ] || return 1
        prop=$dir/module.prop
        [ -f "$prop" ] && [ ! -L "$prop" ] || continue
        count=$((count + 1))
        [ "$count" -le 256 ] || return 1
        version=-
        # Limit input even when a malformed module.prop has a huge line.
        version=$(head -c 8192 "$prop" | awk -F= '
          $1=="versionCode" && NF==2 && $2 ~ /^[0-9]+\r?$/ {
            sub(/\r$/, "", $2); if (length($2)<=12) print $2; exit
          }')
        [ -n "$version" ] || version=-
        state=enabled
        if [ -e "$dir/remove" ] || [ -L "$dir/remove" ]; then state=removing
        elif [ -e "$dir/disable" ] || [ -L "$dir/disable" ]; then state=disabled
        elif [ -e "$dir/skip_mount" ] || [ -L "$dir/skip_mount" ]; then state=skip_mount
        fi
        printf '%s %s %s\n' "$id" "$version" "$state"
    done
    printf '@complete\n'
}

case "${1:-}" in
  capture)
    [ -d "$base" ] && [ ! -L "$base" ] || exit 1
    [ ! -e "$record" ] || [ -f "$record" ] || exit 1
    [ ! -L "$record" ] || exit 1
    if [ -f "$record" ]; then
      IFS=' ' read -r marker previous extra < "$record" || exit 1
      [ "$marker" = '@current' ] && [ -z "$extra" ] || exit 1
      [ "$previous" != "$boot" ] || exit 0
    fi
    tmp=$(mktemp "$base/.boot-inventory.XXXXXX")
    trap 'rm -f "$tmp"' EXIT
    { printf '@current %s\n' "$boot"; scan; } > "$tmp" || exit 1
    if [ -f "$record" ]; then
      # Keep only the preceding completed inventory, not an unbounded history.
      awk 'NR==1 {$1="@previous"; print; next} {print} $0=="@complete"{done=1; exit}
           NR>257 {exit 1} END{if(!done) exit 1}' "$record" >> "$tmp" || exit 1
    fi
    mv -f "$tmp" "$record" ;;
  compare)
    if [ ! -f "$record" ] || [ -L "$record" ]; then
      printf '{"schema":1,"status":"no_baseline"}\n'
      exit 0
    fi
    # Two bounded inventories. Prefer previous when capture already ran this boot.
    size=$(wc -c < "$record")
    [ "$size" -le 80000 ] || exit 1
    scan | awk -v boot="$boot" '
      FILENAME!="-" {
        if ($1=="@current" && NR==1 && NF==2) {current=$2; part=1; next}
        if ($1=="@previous" && part==1 && complete[1] && NF==2) {part=2; next}
        if ($0=="@complete" && part && !complete[part]) {complete[part]=1; next}
        if (!part || complete[part] || NF!=3 || ++rows[part]>256 ||
            $1 !~ /^[A-Za-z0-9][A-Za-z0-9_.-]*$/ || length($1)>128 ||
            ($2!="-" && ($2 !~ /^[0-9]+$/ || length($2)>12)) ||
            $3 !~ /^(enabled|disabled|removing|skip_mount)$/ || (part SUBSEP $1) in old) {
          invalid=1; exit
        }
        old[part,$1]=$2 " " $3; next
      }
      $0=="@complete" {scanned=1; next}
      NF==3 {now[$1]=$2 " " $3; next}
      {invalid=1; exit}
      END {
        if (invalid || !scanned || !complete[1] || (part==2 && !complete[2])) exit 1
        ref=(current==boot ? 2 : 1)
        if (!complete[ref]) {print "{\"schema\":1,\"status\":\"no_baseline\"}"; exit}
        for (id in now) {
          if (!((ref SUBSEP id) in old)) added++
          else if (old[ref,id]!=now[id]) changed++
        }
        for (key in old) {
          split(key, parts, SUBSEP)
          if (parts[1]==ref && !(parts[2] in now)) removed++
        }
        printf "{\"schema\":1,\"status\":\"observed\",\"added\":%d,\"changed\":%d,\"removed\":%d}\n",added,changed,removed
      }' "$record" - ;;
  *) exit 2 ;;
esac
