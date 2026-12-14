#!/system/bin/sh
# Private settings and next-boot payload for Kagami's built-in hosts editor.
set -eu
umask 077
base=/data/adb/kagami_mount_lab
modules=/data/adb/modules
stock=/system/etc/hosts
visible_hosts=/proc/1/root/system/etc/hosts
settings=$base/hosts.settings
run=$base/run
fail() { echo "$*" >&2; exit 1; }
known_provider() {
    case "${1##*/}" in
        bindhosts|hosts|systemless_hosts|magisk-hosts|adaway|adaway_hosts) return 0 ;;
    esac
    for path in "$1/system/etc/hosts" "$1/system/system/etc/hosts"; do
        [ ! -e "$path" ] && [ ! -L "$path" ] || return 0
    done
    return 1
}
provider_id() {
    case "${1##*/}" in ''|*[!A-Za-z0-9._-]*) return 1 ;; esac
    printf '%s\n' "${1##*/}"
}
provider_state() {
    if [ "$2" = live ] || [ "$2" = inventory ]; then
        # Only report positive file-identity evidence. A distinct OverlayFS
        # inode, absent metadata or disabled marker cannot prove absence.
        for path in "$1/system/etc/hosts" "$1/system/system/etc/hosts"; do
            if [ "$path" -ef "$visible_hosts" ]; then echo observed; return; fi
        done
    fi
    if [ -e "$1/disable" ] || [ -L "$1/disable" ] ||
       [ -e "$1/remove" ] || [ -L "$1/remove" ]; then
        echo inactive
    else
        case "$1" in
            "${modules}_update/"*) echo staged ;;
            *) echo installed ;;
        esac
    fi
}
conflict() {
    context=$1
    for dir in "$modules"/* "${modules}_update"/*; do
        [ -d "$dir" ] && known_provider "$dir" || continue
        [ "$context" != live ] || case "$dir" in "${modules}_update/"*) continue ;; esac
        case "$(provider_state "$dir" "$context")" in
            inactive) continue ;;
        esac
        if id=$(provider_id "$dir"); then printf '%s\n' "$id"; return; fi
        # Unknown directory name must not waive a known conflict.
        echo unknown-provider
        return
    done
    return 0
}
# A bare domain blocks ads. An explicit IPv4 address or ::1 maps a hostname.
entries() {
    LC_ALL=C awk '
        { sub(/\r$/, ""); if (!NF) next
          host=tolower($NF)
          if (length(host)>253 || host=="localhost" || host !~ /[.]/ || NF>2) exit 1
          n=split(host,a,"[.]")
          for(i=1;i<=n;i++) if(length(a[i])>63 || a[i] !~ /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/) exit 1
          ip=(NF==1 ? "0.0.0.0" : $1)
          if (ip!="::1" && ip!="::") {
              if(split(ip,a,"[.]")!=4) exit 1
              for(i=1;i<=4;i++) if(a[i]!~/^[0-9]+$/ || length(a[i])>3 || a[i]+0>255 || a[i]~/^0[0-9]/) exit 1
          }
          if (!seen[ip " " host]++) print ip,host
        }'
}
case "${1:-}" in
    inspect-domain)
        [ "$#" -eq 2 ] || fail 'Enter a single domain.'
        domain=${2%.}
        case "$domain" in ''|*[!A-Za-z0-9.-]*) fail 'Enter a valid domain.';; esac
        domain=$(LC_ALL=C awk -v d="$domain" 'BEGIN {
            if(length(d)>253 || d !~ /[.]/ || d ~ /^[.0-9]+$/) exit 1
            n=split(d,a,"[.]")
            for(i=1;i<=n;i++) if(length(a[i])>63 || a[i]!~/^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?$/) exit 1
            print tolower(d)
        }') || fail 'Enter a valid domain.'
        boot=$(cat /proc/sys/kernel/random/boot_id 2>/dev/null || :)
        full=$run/hosts.full
        if [ -z "$boot" ] || [ ! -r "$run/hosts-ready" ] ||
            ! read -r prepared mode < "$run/hosts-ready" ||
            [ "$prepared" != "$boot" ] || [ ! -f "$full" ] || [ -L "$full" ]; then
            echo not_ready
            exit 0
        fi
        LC_ALL=C awk -v domain="$domain" '
          /^[ \t]*#/ || NF<2 { next }
          {
              ip=$1
              if (length(ip)>45 || ip !~ /^[0-9A-Fa-f:.]+$/ || ip !~ /[:.]/) next
              for (i=2;i<=NF;i++) {
                  if ($i ~ /^#/) break
                  name=tolower($i)
                  sub(/\.$/, "", name)
                  if (name!=domain) continue
                  if (ip=="0.0.0.0" || ip=="127.0.0.1" || ip=="::" || ip=="::1") blocked=1
                  else redirected=1
                  if (!(ip in seen) && count<8) { seen[ip]=1; addresses[++count]=ip }
                  break
              }
          }
          END {
              print blocked ? (redirected ? "mixed" : "blocked") : (redirected ? "redirected" : "not_listed")
              for (i=1;i<=count;i++) print addresses[i]
          }
        ' "$full" ;;
    providers)
        # A staged copy is distinct even when its module ID matches one
        # already installed. Report compatibility candidates, not claims of
        # mount presence, except for positive visible file identity.
        for dir in "$modules"/* "${modules}_update"/*; do
            [ -d "$dir" ] && known_provider "$dir" || continue
            id=$(provider_id "$dir") || continue
            scope=installed
            case "$dir" in "${modules}_update/"*) scope=staged ;; esac
            context=inventory
            [ "$scope" != staged ] || context=future
            printf '%s %s %s\n' "$id" "$scope" "$(provider_state "$dir" "$context")"
        done ;;
    read)
        printf 'provider=%s\n' "$(conflict future)"
        if [ -f "$settings" ]; then cat "$settings"; else echo off; fi ;;
    save)
        case "${2:-}" in off|overlay|magic|kasumi) ;; *) fail "Invalid hosts backend";; esac
        other=$(conflict future)
        [ "$2" = off ] || [ -z "$other" ] || fail "Remove $other before enabling Kagami hosts."
        [ "${#3}" -le 16384 ] || fail "Domain list exceeds 16 KiB."
        mkdir -p "$base"
        tmp=$(mktemp "$base/.hosts.XXXXXX")
        trap 'rm -f "$tmp"' EXIT
        echo "$2" > "$tmp"
        printf '%s\n' "$3" | entries >> "$tmp" || fail "Enter a domain or an IPv4/::1 address and hostname per line."
        mv -f "$tmp" "$settings" ;;
    status|load|unload)
        action=$1
        live_result() {
            if [ "$action" = status ]; then
                printf '%s %s %s\n' "$1" "${prepared_mode:--}" "${mounted_mode:--}"
                exit 0
            fi
            fail "$2"
        }
        other=$(conflict live)
        [ -z "$other" ] || live_result conflict "Remove $other before changing live hosts."
        boot=$(cat /proc/sys/kernel/random/boot_id)
        [ -n "$boot" ] && [ -r "$run/hosts-ready" ] &&
            read -r prepared prepared_mode < "$run/hosts-ready" && [ "$prepared" = "$boot" ] ||
            live_result not_prepared "Enable a hosts protocol and reboot once to prepare live controls."
        active=$run/hosts-payload/system/etc/hosts
        original=$run/hosts.original
        full=$run/hosts.full
        [ -f "$original" ] && [ -f "$full" ] && [ -f "$active" ] && [ ! -L "$active" ] ||
            live_result unverified "Live snapshots unavailable. Reboot once to prepare them."
        # Android mksh can close saved exec descriptors for external commands.
        # Pass the same open file as stdin; the shell's fd 9 retains the lock.
        exec 9>"$run/hosts.live.lock"
        if command -v flock >/dev/null 2>&1; then
            flock -x -n 0 <&9 || live_result busy "Hosts is busy or the live lock is unavailable. Try again."
        else
            locked=false
            for bb in /data/adb/ksu/bin/busybox /data/adb/magisk/busybox /data/adb/ap/bin/busybox; do
                if [ -x "$bb" ] && "$bb" flock -x -n 0 <&9; then locked=true; break; fi
            done
            "$locked" || live_result busy "Hosts is busy or the live lock is unavailable. Try again."
        fi
        daemon=${0%/*}/kagamid
        observe_mount() { "$daemon" api hosts-mount; }
        mounted_mode=$(observe_mount) || mounted_mode=unverified
        case "$mounted_mode" in
            not_mounted)
                mounted_mode=-
                live_result not_mounted "The prepared hosts payload is not mounted." ;;
            kasumi|magic|overlay) ;;
            *)
                mounted_mode=-
                live_result unverified "The live hosts backend could not be verified." ;;
        esac
        # The kernel can apply Kasumi mappings by process policy. A root lookup
        # via PID 1 does not prove the rule is missing. Use the observed native
        # mount record for Kasumi and edit only Kagami's own backing file.
        target=$visible_hosts
        if [ "$mounted_mode" = overlay ]; then
            cmp -s "$target" "$full" ||
                live_result unverified "The prepared OverlayFS hosts file is not visible."
            live_result loaded "Live switching is not supported for the staged OverlayFS copy."
        fi
        visible_matches() {
            if [ "$mounted_mode" = kasumi ]; then
                cmp -s "$active" "$1" && [ "$(observe_mount)" = kasumi ]
            else
                cmp -s "$target" "$1"
            fi
        }
        if [ "$mounted_mode" = magic ]; then
            cmp -s "$target" "$active" ||
                live_result unverified "The active hosts view differs from Kagami's payload."
        fi
        size=$(wc -c < "$original")
        current_size=$(wc -c < "$active")
        full_size=$(wc -c < "$full")
        live=unverified
        if cmp -s "$active" "$full"; then
            live=loaded
        elif cmp -s "$active" "$original"; then
            live=unloaded
        elif [ "$current_size" -gt "$size" ] && [ "$current_size" -lt "$full_size" ] &&
            head -c "$current_size" "$full" | cmp -s - "$active"; then
            live=interrupted
        fi
        if [ "$action" = status ]; then
            live_result "$live" ""
        fi
        [ "$live" != unverified ] || fail "Live hosts changed unexpectedly. Reboot to restore the prepared payload."
        case "$action" in
            unload)
                [ "$live" != unloaded ] || exit 0
                truncate -s "$size" "$active" || fail "Could not unload hosts."
                if ! visible_matches "$original"; then
                    tail -c "+$((size + 1))" "$full" >> "$active"
                    fail "This backend does not expose live payload changes."
                fi ;;
            load)
                [ "$live" != loaded ] || exit 0
                if ! tail -c "+$((current_size + 1))" "$full" >> "$active" || ! visible_matches "$full"; then
                    truncate -s "$current_size" "$active"
                    fail "Could not activate the prepared hosts file."
                fi ;;
        esac ;;
    prepare)
        [ -f "$settings" ] || exit 0
        boot=$(cat /proc/sys/kernel/random/boot_id)
        [ -n "$boot" ] || exit 1
        mkdir -p "$run"
        # The orchestrator runs once per boot. Never replace a live source.
        if [ -f "$run/mount_orchestrator_boot" ] && [ "$(cat "$run/mount_orchestrator_boot")" = "$boot" ]; then exit 0; fi
        rm -f "$run/hosts-ready"
        other=$(conflict future)
        [ -z "$other" ] || fail "Kagami hosts paused. Remove $other before enabling it."
        exec 3< "$settings"
        IFS= read -r mode <&3
        case "$mode" in off) exit 0;; overlay|magic|kasumi) ;; *) fail "Invalid hosts backend";; esac
        dir=$run/hosts-payload/system/etc
        mkdir -p "$dir"
        tmp=$(mktemp "$dir/.hosts.XXXXXX")
        trap 'rm -f "$tmp"' EXIT
        tee "$run/hosts.original" < "$stock" > "$tmp"
        printf '\n' >> "$tmp"
        mappings=$(entries <&3) || fail "Invalid saved hosts entries."
        rows=$(mktemp "$run/.rows.XXXXXX")
        trap 'rm -f "$tmp" "$rows"' EXIT
        # POSIX pipelines only return the last command's status. Record
        # producer success separately before publishing the assembled payload.
        trap 'rm -f "$tmp" "$rows" "$rows.manual" "$rows.count"' EXIT
        printf '%s\n' "$mappings" > "$rows.manual"
        (sh "${0%/*}/hosts-feeds.sh" append && printf 'ok\n' > "$rows") |
        awk -v base="$base" -v manual="$rows.manual" -v counter="$rows.count" '
            BEGIN {
                while ((getline h < (base "/hosts.allow")) > 0) allow[h]=1
                while ((getline h < (base "/hosts.deny")) > 0) deny[h]=1
                for (h in deny) if (!(h in allow)) {print "0.0.0.0",h; blocked[h]=1; n++}
            }
            NF==2 {
                h=$2
                if (h in allow || h in deny) next
                if (FILENAME==manual) custom[h]=1
                else if (h in custom) next
                print
                if (($1=="0.0.0.0" || $1=="127.0.0.1" || $1=="::" || $1=="::1") && !(h in blocked)) {
                    blocked[h]=1
                    n++
                }
            }
            END {print n+0 > counter}
        ' "$rows.manual" - >> "$tmp"
        [ "$(cat "$rows")" = ok ] || fail "Could not read cached blocklists."
        chmod 0644 "$tmp"
        if [ -x /system/bin/chcon ]; then /system/bin/chcon u:object_r:system_file:s0 "$tmp"; fi
        cp "$tmp" "$run/hosts.full"
        chmod 0600 "$run/hosts.full"
        mv -f "$tmp" "$dir/hosts"
        mv "$rows.count" "$base/hosts.count"
        printf '%s %s\n' "$boot" "$mode" > "$run/hosts-ready" ;;
    *) exit 2 ;;
esac
