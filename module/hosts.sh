#!/system/bin/sh
# Private settings and next-boot payload for Kagami's built-in hosts editor.
set -eu
umask 077
base=/data/adb/kagami_mount_lab
modules=/data/adb/modules
stock=/system/etc/hosts
settings=$base/hosts.settings
run=$base/run
fail() { echo "$*" >&2; exit 1; }
conflict() {
    for dir in "$modules"/* "${modules}_update"/*; do
        [ -d "$dir" ] || continue
        id=${dir##*/}
        case "$id" in
            bindhosts|hosts|systemless_hosts|magisk-hosts|adaway|adaway_hosts) echo "$id"; return ;;
        esac
        for path in "$dir/system/etc/hosts" "$dir/system/system/etc/hosts"; do
            if [ -e "$path" ] || [ -L "$path" ]; then echo "$id"; return; fi
        done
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
    read)
        printf 'provider=%s\n' "$(conflict)"
        if [ -f "$settings" ]; then cat "$settings"; else echo off; fi ;;
    save)
        case "${2:-}" in off|overlay|magic|kasumi) ;; *) fail "Invalid hosts backend";; esac
        other=$(conflict)
        [ "$2" = off ] || [ -z "$other" ] || fail "Remove $other before enabling Kagami hosts."
        [ "${#3}" -le 16384 ] || fail "Domain list exceeds 16 KiB."
        mkdir -p "$base"
        tmp=$(mktemp "$base/.hosts.XXXXXX")
        trap 'rm -f "$tmp"' EXIT
        echo "$2" > "$tmp"
        printf '%s\n' "$3" | entries >> "$tmp" || fail "Enter a domain or an IPv4/::1 address and hostname per line."
        mv -f "$tmp" "$settings" ;;
    load|unload)
        other=$(conflict)
        [ -z "$other" ] || fail "Remove $other before changing live hosts."
        boot=$(cat /proc/sys/kernel/random/boot_id)
        [ -r "$run/hosts-ready" ] && read -r prepared mode < "$run/hosts-ready" &&
            [ "$prepared" = "$boot" ] || fail "Enable a hosts protocol and boot once to prepare live controls."
        active=$run/hosts-payload/system/etc/hosts
        original=$run/hosts.original
        full=$run/hosts.full
        [ -f "$original" ] && [ -f "$full" ] && [ -f "$active" ] && [ ! -L "$active" ] ||
            fail "Live snapshots unavailable. Reboot once to prepare them."
        exec 9>"$run/hosts.live.lock"
        flock -x 9 || fail "Cannot lock the live hosts file."
        # Mutate only our private source. Bind mounts may pin its inode.
        # The original bytes are an exact prefix of the prepared file.
        target=/proc/1/root/system/etc/hosts
        cmp -s "$target" "$active" || fail "The active hosts view differs from Kagami's payload."
        size=$(wc -c < "$original")
        case "$1" in
            unload)
                cmp -s "$active" "$original" && exit 0
                cmp -s "$active" "$full" || fail "Prepared hosts changed unexpectedly."
                truncate -s "$size" "$active"
                if ! cmp -s "$target" "$original"; then
                    tail -c "+$((size + 1))" "$full" >> "$active"
                    fail "This backend does not expose live payload changes."
                fi ;;
            load)
                cmp -s "$active" "$full" && exit 0
                cmp -s "$active" "$original" || fail "Live hosts changed unexpectedly."
                if ! tail -c "+$((size + 1))" "$full" >> "$active" || ! cmp -s "$target" "$full"; then
                    truncate -s "$size" "$active"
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
        other=$(conflict)
        [ -z "$other" ] || fail "Kagami hosts paused. Remove $other before enabling it."
        exec 3< "$settings"
        IFS= read -r mode <&3
        case "$mode" in off) exit 0;; overlay|magic|kasumi) ;; *) fail "Invalid hosts backend";; esac
        dir=$run/hosts-payload/system/etc
        mkdir -p "$dir"
        tmp=$(mktemp "$dir/.hosts.XXXXXX")
        trap 'rm -f "$tmp"' EXIT
        cat "$stock" > "$run/hosts.original"
        cat "$run/hosts.original" > "$tmp"
        printf '\n' >> "$tmp"
        mappings=$(entries <&3) || fail "Invalid saved hosts entries."
        rows=$(mktemp "$run/.rows.XXXXXX")
        trap 'rm -f "$tmp" "$rows"' EXIT
        sh "${0%/*}/hosts-feeds.sh" append > "$rows"
        printf '%s\n' "$mappings" > "$rows.manual"
        trap 'rm -f "$tmp" "$rows" "$rows.manual" "$rows.count"' EXIT
        awk -v base="$base" -v manual="$rows.manual" -v counter="$rows.count" '
            BEGIN {
                while ((getline h < (base "/hosts.allow")) > 0) allow[h]=1
                while ((getline h < (base "/hosts.deny")) > 0) deny[h]=1
                for (h in deny) if (!(h in allow)) {print "0.0.0.0",h; blocked[h]=1}
            }
            NF==2 {
                h=$2
                if (h in allow || h in deny) next
                if (FILENAME==manual) custom[h]=1
                else if (h in custom) next
                print
                if ($1=="0.0.0.0" || $1=="127.0.0.1" || $1=="::" || $1=="::1") blocked[h]=1
            }
            END {n=0; for(h in blocked) n++; print n > counter}
        ' "$rows.manual" "$rows" >> "$tmp"
        chmod 0644 "$tmp"
        if [ -x /system/bin/chcon ]; then /system/bin/chcon u:object_r:system_file:s0 "$tmp"; fi
        cp "$tmp" "$run/hosts.full"
        chmod 0600 "$run/hosts.full"
        mv -f "$tmp" "$dir/hosts"
        mv "$rows.count" "$base/hosts.count"
        printf '%s %s\n' "$boot" "$mode" > "$run/hosts-ready" ;;
    *) exit 2 ;;
esac
