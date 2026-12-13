#!/system/bin/sh
set -eu
umask 077
base=/data/adb/kagami_mount_lab
defaults=${0%/*}/hosts-sources.txt
cache=$base/hosts-cache
sources() {
    if [ -f "$base/hosts.sources" ]; then cat "$base/hosts.sources"; else cat "$defaults"; fi
}
valid_sources() {
    LC_ALL=C awk 'NF {
        if (NR>16 || length($0)>2048 || $0 !~ /^https:\/\/[A-Za-z0-9.-]+\// || $0 ~ /[[:space:][:cntrl:]]/) exit 1
        if (!seen[$0]++) print
    }'
}
key() { printf %s "$1" | sha256sum | cut -d " " -f1; }
normalize() {
    LC_ALL=C awk '
    {
      if (index($0, "\r")) sub(/\r$/, "")
      # A cosmetic selector may start with a domain. Only whitespace-delimited
      # comments are safe to strip before interpreting a bare domain.
      if (index($0, "#")) sub(/(^|[[:space:]])#.*/, "")
      # DNS RPZ uses CNAME . to return NXDOMAIN for this exact owner.
      if (NF >= 3 && $NF == "." && toupper($0) ~ /^[[:space:]]*[A-Z0-9.-]+[[:space:]]+([0-9]+[[:space:]]+)?(IN[[:space:]]+)?CNAME[[:space:]]+\.[[:space:]]*$/) {
          owner=$1
          sub(/\.$/, "", owner)
          $0=owner
      }
      if ($1=="0.0.0.0" || $1=="127.0.0.1" || $1=="::" || $1=="::1") start=2
      else if (NF==1) start=1
      else next
      for (i=start;i<=NF;i++) {
          h=tolower($i)
          if (length(h)>253 || h !~ /[.]/ || h ~ /^[.0-9]+$/ || h ~ /(^|\.)localhost$/) continue
          n=split(h,a,"[.]"); valid=1
          for(j=1;j<=n;j++) if(length(a[j])>63 || a[j]!~/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/) valid=0
          if(valid) {print "0.0.0.0",h; found=1}
      }
    } END {if(!found) exit 1}'
}
fetch() {
    if command -v curl >/dev/null 2>&1; then
        curl -q -gfLsS --proto '=https' --proto-redir '=https' --connect-timeout 8 --max-time 60 --max-filesize 33554432 -o "$2" -- "$1"
    else
        echo "HTTPS downloads require curl on this device." >&2
        return 1
    fi
}
case "${1:-}" in
    status)
        cat "$base/hosts.count" 2>/dev/null || echo unknown
        cat "$base/hosts.hours" 2>/dev/null || echo 24
        sources | while IFS= read -r url; do
            stamp=$(stat -c %Y "$cache/$(key "$url")" 2>/dev/null || echo 0)
            printf '%s %s\n' "$stamp" "$url"
        done ;;
    schedule)
        case "$2" in 0|6|12|24|48|168) ;; *) exit 1 ;; esac
        mkdir -p "$base"
        tmp=$(mktemp "$base/.hours.XXXXXX"); echo "$2" > "$tmp"; mv "$tmp" "$base/hosts.hours" ;;
    worker)
        while [ -d "${0%/*}" ] && [ ! -e "${0%/*}/disable" ] && [ ! -e "${0%/*}/remove" ]; do
            hours=$(cat "$base/hosts.hours" 2>/dev/null || echo 24)
            mode=$(head -n 1 "$base/hosts.settings" 2>/dev/null || echo off)
            last=$(cat "$base/hosts.attempt" 2>/dev/null || echo 0)
            now=$(date +%s)
            case "$hours" in 6|12|24|48|168)
                if [ "$mode" != off ] && { [ "$now" -lt "$last" ] || [ $((now-last)) -ge $((hours*3600)) ]; }; then
                    sh "$0" refresh || true
                fi ;;
            esac
            sleep 300
        done ;;
    allow|deny)
        file=$base/hosts.$1
        if [ "$#" -eq 1 ]; then
            if [ -f "$file" ]; then cat "$file"; fi
            exit 0
        fi
        mkdir -p "$base"
        tmp=$(mktemp "$base/.domains.XXXXXX")
        trap 'rm -f "$tmp"' EXIT
        printf '%s\n' "$2" | LC_ALL=C awk 'NF {
            h=tolower($0); if(length(h)>253 || h !~ /[.]/ || h ~ /^[0-9.]+$/) exit 1
            n=split(h,a,"[.]"); for(i=1;i<=n;i++) if(length(a[i])>63 || a[i]!~/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/) exit 1
            if(!seen[h]++) print h
        }' > "$tmp" || { echo "Enter one exact domain per line." >&2; exit 1; }
        mv "$tmp" "$file" ;;
    list) sources ;;
    save)
        mkdir -p "$base"
        tmp=$(mktemp "$base/.sources.XXXXXX")
        trap 'rm -f "$tmp"' EXIT
        printf '%s\n' "$2" | valid_sources > "$tmp" || { echo "Enter up to 16 HTTPS file URLs, one per line." >&2; exit 1; }
        mv -f "$tmp" "$base/hosts.sources" ;;
    refresh)
        mkdir -p "$cache"
        tmp=$(mktemp -d "$cache/.download.XXXXXX")
        trap 'rm -rf "$tmp"' EXIT
        date +%s > "$tmp/attempt"
        mv "$tmp/attempt" "$base/hosts.attempt"
        sources > "$tmp/list"
        failed=0
        while IFS= read -r url; do
            file=$cache/$(key "$url")
            if (ulimit -f 65536; fetch "$url" "$tmp/raw") && normalize < "$tmp/raw" > "$tmp/rows"; then
                mv -f "$tmp/rows" "$file"
            else
                echo "Could not refresh $url" >&2
                failed=1
            fi
        done < "$tmp/list"
        exit "$failed" ;;
    append)
        sources | while IFS= read -r url; do
            file=$cache/$(key "$url")
            if [ -f "$file" ]; then cat "$file"; fi
        done | LC_ALL=C sort -u ;;
    *) exit 2 ;;
esac
