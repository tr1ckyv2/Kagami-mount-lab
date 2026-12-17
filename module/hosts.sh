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
# Optional, coarse boot preparation timing. No clock processes on the hot path.
hosts_clock() {
    local uptime idle seconds fraction
    IFS=' ' read -r uptime idle </proc/uptime || return 1
    seconds=${uptime%.*}
    fraction=${uptime#*.}
    case "$seconds" in ''|*[!0-9]*) return 1 ;; esac
    [ "${#seconds}" -le 8 ] || return 1
    case "$fraction" in [0-9][0-9]) ;; *) return 1 ;; esac
    hosts_ticks=$((seconds * 100 + 1$fraction - 100))
}
record_hosts_timing() (
    [ -f "$base/diagnostic-logging.enabled" ] && [ ! -L "$base/diagnostic-logging.enabled" ] || exit 0
    measurement=$(mktemp "$run/.hosts-times.XXXXXX") || exit 0
    trap 'rm -f "$measurement"' EXIT
    printf '%s %s %s %s %s %s\n' "$boot" "$identity" "$hosts_engine" "$1" "$2" "$3" > "$measurement" &&
        mv -f "$measurement" "$run/hosts-prepare-times"
)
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
entries() (
    helper=${0%/*}/bin/kagami-hosts-normalize
    if [ "${KAGAMI_HOSTS_ENGINE:-legacy}" = rust ] &&
        [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
        command -v timeout >/dev/null 2>&1; then
        exec timeout -k 1 3 "$helper" --manual-entries-v1
    fi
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
)
case "${1:-}" in
    inspect-domain|inspect-domain-why)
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
        helper=${0%/*}/bin/kagami-hosts-normalize
        rust_lookup=false
        if [ "${KAGAMI_HOSTS_ENGINE:-legacy}" = rust ] &&
            [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
            command -v timeout >/dev/null 2>&1; then
            rust_lookup=true
        fi
        if [ "$1" = inspect-domain-why ]; then
            marker=$run/hosts-evidence.current
            identity=$(stat -c '%i:%s:%Y' "$full") || fail "Hosts evidence unavailable."
            if [ ! -r "$marker" ] ||
                ! read -r observed expected name < "$marker" ||
                [ "$observed" != "$boot" ] || [ "$expected" != "$identity" ]; then
                echo unverified
                exit 0
            fi
            case "$name" in .hosts-evidence.*) ;; *) fail "Invalid evidence directory." ;; esac
            case "${name##*.}" in ''|*[!a-zA-Z0-9]*) fail "Invalid evidence directory." ;; esac
            [ "$name" = ".hosts-evidence.${name##*.}" ] || fail "Invalid evidence directory."
            evidence=$run/$name
            [ -d "$evidence" ] && [ ! -L "$evidence" ] || fail "Hosts evidence unavailable."
            evidence_unchanged() {
                [ "$(stat -c '%i:%s:%Y' "$full")" = "$identity" ] &&
                    [ "$(cat "$marker")" = "$boot $identity $name" ]
            }
            if "$rust_lookup"; then
                report=$(timeout -k 1 12 "$helper" --inspect-domain-why-v1 "$domain" "$evidence") ||
                    fail "Hosts evidence unavailable."
                evidence_unchanged || { echo unverified; exit 0; }
                printf '%s\n' "$report"
                exit 0
            fi
            stock_match=$(LC_ALL=C awk -v domain="$domain" '
                !/^[ \t]*#/ && NF>=2 {
                    for(i=2;i<=NF;i++) {
                        if($i~/^#/) break
                        h=tolower($i); sub(/\.$/, "", h)
                        if(h==domain) { print "stock"; exit }
                    }
                }' "$evidence/stock") || fail "Hosts evidence unavailable."
            allow_match=$(LC_ALL=C awk -v d="$domain" '$0==d {print "allow"; exit}' "$evidence/allow") || fail "Hosts evidence unavailable."
            deny_match=$(LC_ALL=C awk -v d="$domain" '$0==d {print "deny"; exit}' "$evidence/deny") || fail "Hosts evidence unavailable."
            manual_match=$(LC_ALL=C awk -v d="$domain" '$2==d {print "manual"; exit}' "$evidence/manual") || fail "Hosts evidence unavailable."
            source_matches=$(
                if [ -f "$evidence/feeds/sources" ]; then
                    shift 2
                    while read -r index origin hash; do
                        case "$hash" in ''|*[!0-9a-f]*) exit 1 ;; esac
                        [ "${#hash}" -eq 64 ] || exit 1
                        set -- "$@" "$evidence/feeds/$hash"
                    done < "$evidence/feeds/sources"
                    [ "$#" -gt 0 ] || exit 0
                    LC_ALL=C awk -v d="$domain" -v names="$evidence/feeds/sources" '
                        BEGIN {
                            while ((getline < names)>0) {
                                labels[$3]=$1 " " $2
                            }
                        }
                        $2==d && !seen[FILENAME]++ {
                            n=split(FILENAME, parts, "/")
                            if (parts[n] in labels) print "feed " labels[parts[n]]
                        }
                    ' "$@"
                fi
            ) || fail "Hosts evidence unavailable."
            evidence_unchanged || {
                    echo unverified
                    exit 0
                }
            if [ -n "$allow_match" ]; then reason=allow
            elif [ -n "$deny_match" ]; then reason=deny
            elif [ -n "$manual_match" ]; then reason=manual
            elif [ -n "$source_matches" ]; then reason=feed
            else reason=none
            fi
            printf 'reason %s\n' "$reason"
            [ -z "$stock_match" ] || echo stock
            [ -z "$source_matches" ] || printf '%s\n' "$source_matches"
            exit 0
        fi
        if "$rust_lookup"; then
            exec timeout -k 1 12 "$helper" --inspect-domain-v1 "$domain" "$full"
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
        evidence=''
        rows=''
        trap 'rm -f "$tmp"; [ -z "$rows" ] || rm -f "$rows" "$rows.count"; [ -z "$evidence" ] || rm -rf "$evidence"' EXIT
        evidence=$(mktemp -d "$run/.hosts-evidence.XXXXXX")
        rows=$(mktemp "$run/.rows.XXXXXX")
        measure_hosts=false
        if [ -f "$base/diagnostic-logging.enabled" ] && [ ! -L "$base/diagnostic-logging.enabled" ] &&
            hosts_clock; then
            measure_hosts=true
            hosts_start=$hosts_ticks
        fi
        cp "$stock" "$evidence/stock"
        cp "$evidence/stock" "$tmp"
        printf '\n' >> "$tmp"
        entries <&3 > "$evidence/manual" || fail "Invalid saved hosts entries."
        for list in allow deny; do
            if [ -f "$base/hosts.$list" ]; then
                ln "$base/hosts.$list" "$evidence/$list"
            else
                : > "$evidence/$list"
            fi
        done
        helper=${0%/*}/bin/kagami-hosts-normalize
        counter=$rows.count
        hosts_engine=legacy
        if "$measure_hosts"; then hosts_clock && hosts_inputs=$hosts_ticks || measure_hosts=false; fi
        if [ "${KAGAMI_HOSTS_ENGINE:-legacy}" = rust ] &&
            [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
            command -v timeout >/dev/null 2>&1; then
            counter=$evidence/count
            hosts_engine=rust
            sh "${0%/*}/hosts-feeds.sh" assemble "$evidence" >> "$tmp" ||
                fail "Could not assemble Hosts rules."
        else
            # POSIX pipelines only return the last command's status. Record
            # producer success separately before publishing the assembled payload.
            (sh "${0%/*}/hosts-feeds.sh" append "$evidence" && printf 'ok\n' > "$rows") |
            awk -v base="$evidence" -v manual="$evidence/manual" -v counter="$rows.count" '
                BEGIN {
                    while ((getline h < (base "/allow")) > 0) excluded[h]=1
                    while ((getline h < (base "/deny")) > 0) deny[h]=1
                    for (h in deny) {
                        if (!(h in excluded)) {print "0.0.0.0",h; blocked[h]=1; n++}
                        excluded[h]=1
                    }
                    split("", deny)
                }
                NF==2 {
                    h=$2
                    if (h in excluded) next
                    if (FILENAME==manual) {custom[h]=1; has_custom=1}
                    else if (has_custom && (h in custom)) next
                    print
                    if (($1=="0.0.0.0" || $1=="127.0.0.1" || $1=="::" || $1=="::1") && !(h in blocked)) {
                        blocked[h]=1
                        n++
                    }
                }
                END {print n+0 > counter}
            ' "$evidence/manual" - >> "$tmp" || fail "Could not assemble Hosts rules."
            [ "$(cat "$rows")" = ok ] || fail "Could not read cached blocklists."
        fi
        [ -f "$counter" ] && [ ! -L "$counter" ] || fail "Missing Hosts block count."
        if "$measure_hosts"; then hosts_clock && hosts_assembled=$hosts_ticks || measure_hosts=false; fi
        chmod 0644 "$tmp"
        if [ -x /system/bin/chcon ]; then /system/bin/chcon u:object_r:system_file:s0 "$tmp"; fi
        cp "$evidence/stock" "$run/hosts.original"
        cp "$tmp" "$evidence/full"
        chmod 0600 "$evidence/full"
        mv -f "$evidence/full" "$run/hosts.full"
        mv -f "$tmp" "$dir/hosts"
        mv "$counter" "$base/hosts.count"
        identity=$(stat -c '%i:%s:%Y' "$run/hosts.full") || fail "Could not identify prepared Hosts."
        printf '%s %s %s\n' "$boot" "$identity" "${evidence##*/}" > "$rows"
        published=$evidence
        evidence=''
        mv -f "$rows" "$run/hosts-evidence.current"
        printf '%s %s\n' "$boot" "$mode" > "$run/hosts-ready"
        if "$measure_hosts" && hosts_clock &&
            [ "$hosts_start" -le "$hosts_inputs" ] && [ "$hosts_inputs" -le "$hosts_assembled" ] &&
            [ "$hosts_assembled" -le "$hosts_ticks" ]; then
            record_hosts_timing "$(((hosts_inputs - hosts_start) * 10))" \
                "$(((hosts_assembled - hosts_inputs) * 10))" \
                "$(((hosts_ticks - hosts_assembled) * 10))" || :
        fi
        for candidate in "$run"/.hosts-evidence.*; do
            [ -d "$candidate" ] && [ ! -L "$candidate" ] || continue
            suffix=${candidate##*.}
            [ "${#suffix}" -eq 6 ] || continue
            case "$suffix" in *[!a-zA-Z0-9]*) continue ;; esac
            [ "$candidate" = "$published" ] || rm -rf "$candidate"
        done ;;
    *) exit 2 ;;
esac
