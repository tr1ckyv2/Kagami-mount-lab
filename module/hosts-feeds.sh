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
    { sub(/#.*/, ""); sub(/\r$/, "")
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
