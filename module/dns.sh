#!/system/bin/sh
# IPv4-only, local-phone DNS routing. No tethered-client or IPv6 interception.
# Configuration is consumed once per boot. Netfilter rules expire on reboot.
# Do not block early boot while Android SettingsProvider starts.
set -eu
umask 077
base=/data/adb/kagami_mount_lab
cfg=$base/dns.profile
chain=KGM_DNS_V2_IPV4
fail() { echo "$*" >&2; exit 1; }
profile() {
    case "$1" in
        off) echo off ;;
        quad9) echo 'quad9 9.9.9.11 149.112.112.11 - -' ;;
        google) echo 'google 8.8.8.8 8.8.4.4 - -' ;;
        cloudflare) echo 'cloudflare 1.1.1.1 1.0.0.1 - -' ;;
        adguard) echo 'adguard 94.140.14.14 94.140.15.15 - -' ;;
        cleanbrowsing) echo 'cleanbrowsing 185.228.168.9 185.228.169.9 - -' ;;
        custom)
            { [ "$#" = 3 ] || [ "$#" = 5 ]; } || return 1
            for ip in "$2" "$3"; do
                case "$ip" in ''|*[!0-9.]*) return 1 ;; esac
                printf '%s\n' "$ip" | LC_ALL=C awk -F '[.]' 'NF!=4 {exit 1} {for(i=1;i<=4;i++) if($i!~/^[0-9]+$/ || length($i)>3 || $i+0>255 || $i~/^0[0-9]/) exit 1}' || return 1
            done
            # Retain the five-field format consumed by the installed WebUI.
            # Ignore old IPv6 fields; the module never uses them.
            printf 'custom %s %s - -\n' "$2" "$3" ;;
        *) return 1 ;;
    esac
}
restore_private() {
    [ -f "$base/dns.private-before" ] || return 0
    old=$(cat "$base/dns.private-before")
    case "$old" in null|off|hostname|opportunistic) ;; *) fail 'Invalid saved Private DNS mode.' ;; esac
    current=$(read_private_mode) || fail 'Cannot read Android Private DNS; keeping saved setting for retry.'
    if [ "$current" = off ]; then
        if [ "$old" = null ]; then settings delete global private_dns_mode >/dev/null
        else settings put global private_dns_mode "$old"; fi
    fi
    rm -f "$base/dns.private-before"
}
nat() { iptables -w 3 -t nat "$@"; }
dns_jump() {
    op=$1 proto=$2
    set -- "$op" OUTPUT
    if [ "$op" = -I ]; then set -- "$@" 1; fi
    nat "$@" -p "$proto" --dport 53 -j "$chain"
}
install_ipv4() {
    nat -N "$chain" || return 1
    chain_created=1
    nat -A "$chain" -d 127.0.0.0/8 -j RETURN || return 1
    if [ "$1" != "$2" ] && [ "$2" != - ]; then
        nat -A "$chain" -m statistic --mode nth --every 2 --packet 0 -j DNAT --to-destination "$2" ||
            echo "iptables: secondary IPv4 DNS rule unavailable; using primary" >&2
    fi
    nat -A "$chain" -j DNAT --to-destination "$1" || return 1
    for proto in udp tcp; do dns_jump -I "$proto" || return 1; done
}
rollback() {
    [ "$chain_created" = 1 ] || return 0
    for proto in udp tcp; do
        dns_jump -D "$proto" 2>/dev/null || :
    done
    nat -F "$chain" && nat -X "$chain" || :
}
read_private_mode() {
    private_value=$(settings get global private_dns_mode 2>/dev/null) || return 1
    case "$private_value" in
        off|opportunistic|hostname|null) printf '%s\n' "$private_value" ;;
        *) return 1 ;;
    esac
}
apply_ipv4() (
    # Run with isolated shell variables; never override Android Private DNS.
    private_mode=$1 mode=$2 primary=$3 secondary=$4
    if [ "$private_mode" != off ]; then
        echo 'blocked (Android Private DNS)' > "$state/status"
        fail 'IPv4 DNS routing not applied: Android Private DNS is not off.'
    fi
    chain_created=0
    if ! install_ipv4 "$primary" "$secondary"; then
        rollback
        echo failed > "$state/status"
        fail 'IPv4 DNS NAT setup failed; no IPv6 or tethering rules were attempted.'
    fi
    printf '%s (IPv4)\n' "$mode" > "$state/status"
    echo "DNS NAT configured: $mode (IPv4 only, phone traffic)"
)
retry_ipv4() (
    mode=$1 primary=$2 secondary=$3
    attempt=0
    while [ "$attempt" -lt 30 ]; do
        sleep 3
        attempt=$((attempt + 1))
        private_mode=$(read_private_mode) || private_mode=''
        if [ ! -r "$cfg" ] || [ "$(cat "$cfg")" != "$snapshot" ]; then
            echo 'inactive (profile changed)' > "$state/status"
            echo 'Saved DNS profile changed before activation. No rules added.'
            exit 0
        fi
        if [ -n "$private_mode" ]; then
            apply_ipv4 "$private_mode" "$mode" "$primary" "$secondary"
            exit $?
        fi
    done
    echo 'failed (Android settings unavailable)' > "$state/status"
    fail 'Android Private DNS mode was still unreadable after 30 attempts. No rules added.'
)
case "${1:-}" in
    export-log)
        # Never read resolver logs unless logging is explicitly enabled and requested.
        [ -f "$base/diagnostic-logging.enabled" ] || fail 'Diagnostic logging is disabled.'
        dir=/sdcard/Download
        mkdir -p "$base" "$dir"
        tmp=$(mktemp "$base/.dns-events.XXXXXX")
        trap 'rm -f "$tmp" "$tmp.rows"' EXIT
        logcat -d -v threadtime -s 'DnsResolver:V' 'resolv:V' 'DnsProxyListener:V' 'dnsmasq:V' '*:S' > "$tmp" || fail 'Cannot read the Android resolver log.'
        awk 'tolower($0) ~ /query|getaddrinfo|gethostby|res_n(send|query)|resolvehost|lookup/ {print}' "$tmp" > "$tmp.rows"
        [ -s "$tmp.rows" ] || fail 'No DNS query events are available in the Android log buffer.'
        out="$dir/Kagami-DNS-$(date +%Y%m%d-%H%M%S)-$$.txt"
        (set -C; : > "$out") || exit 1
        tail -n 500 "$tmp.rows" > "$out" || { rm -f "$out"; exit 1; }
        echo "$out" ;;
    connection)
        boot=$(cat /proc/sys/kernel/random/boot_id)
        state=$base/run/dns.$boot/status
        if [ ! -f "$state" ]; then echo disconnected; exit 0; fi
        status=$(cat "$state")
        case "$status" in
            *'(IPv4)') ;;
            *) echo disconnected; exit 0 ;;
        esac
        if [ "$(settings get global private_dns_mode)" != off ]; then
            echo unknown; exit 0
        fi
        rules=$(nat -S "$chain") || { echo unknown; exit 0; }
        case "$rules" in *' -j DNAT '*) ;; *) echo disconnected; exit 0 ;; esac
        for proto in udp tcp; do
            dns_jump -C "$proto" >/dev/null 2>&1 || { echo unknown; exit 0; }
        done
        echo "connected $status" ;;
    read)
        if [ -f "$cfg" ]; then cat "$cfg"; else echo off; fi
        if [ -f "$base/dns.custom" ]; then cat "$base/dns.custom"; else echo custom; fi
        boot=$(cat /proc/sys/kernel/random/boot_id)
        if [ -f "$base/run/dns.$boot/status" ]; then cat "$base/run/dns.$boot/status"; else echo inactive; fi ;;
    save)
        shift
        value=$(profile "$@") || fail 'Invalid DNS profile or IP address.'
        mkdir -p "$base"
        tmp=$(mktemp "$base/.dns.XXXXXX")
        trap 'rm -f "$tmp"' EXIT
        if [ "$1" = custom ]; then
            printf '%s\n' "$value" > "$tmp"; mv -f "$tmp" "$base/dns.custom"
            tmp=$(mktemp "$base/.dns.XXXXXX")
        fi
        printf '%s\n' "$value" > "$tmp"
        mv -f "$tmp" "$cfg"
        if [ "$1" = off ]; then restore_private; fi ;;
    uninstall)
        boot=$(cat /proc/sys/kernel/random/boot_id) || exit 1
        status_file="$base/run/dns.$boot/status"
        if [ ! -L "$base/run" ] && [ ! -L "${status_file%/*}" ] &&
           [ ! -L "$status_file" ] && [ -f "$status_file" ]; then
            case "$(cat "$status_file")" in
                *'(IPv4)')
                    chain_created=1
                    rollback ;;
            esac
        fi
        if [ ! -L "$base/dns.private-before" ]; then restore_private; fi ;;
    restore) restore_private ;;
    boot)
        if [ ! -f "$cfg" ]; then exit 0; fi
        set -f
        snapshot=$(cat "$cfg") || fail 'Cannot read the saved DNS profile.'
        read -r mode a b c d <<PROFILE
$snapshot
PROFILE
        if [ "$mode" = off ]; then restore_private; exit 0; fi
        value=$(profile "$mode" "$a" "$b" "$c" "$d") || fail 'Invalid saved DNS profile.'
        set -- $value
        boot=$(cat /proc/sys/kernel/random/boot_id)
        state=$base/run/dns.$boot
        mkdir -p "$base/run"
        if [ -d "$state" ]; then exit 0; fi
        mkdir "$state" || exit 1
        echo failed > "$state/status"
        # The early hook must never wait for a SettingsProvider round trip.
        echo 'pending (Android settings)' > "$state/status"
        (
            exec </dev/null >/dev/null 2>&1
            retry_ipv4 "$mode" "$2" "$3"
            result=$?
            if [ -f "$base/diagnostic-logging.enabled" ]; then
                printf 'DNS retry completed: exit %s\n' "$result" >>"$state/retry.log"
            fi
            exit "$result"
        ) &
        echo 'IPv4 DNS pending: waiting for Android Private DNS settings.' ;;
    *) exit 2 ;;
esac
