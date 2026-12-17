#!/system/bin/sh
set -eu
umask 077
base=/data/adb/kagami_mount_lab
defaults=${0%/*}/hosts-sources.txt
cache_root=$base/hosts-cache
cache=$cache_root
sources() {
    if [ -f "$base/hosts.sources" ]; then cat "$base/hosts.sources"; else cat "$defaults"; fi
}
valid_sources() (
    helper=${0%/*}/bin/kagami-hosts-normalize
    if [ "${KAGAMI_HOSTS_ENGINE:-legacy}" = rust ] &&
        [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
        command -v timeout >/dev/null 2>&1; then
        exec timeout -k 1 3 "$helper" --source-urls-v1
    fi
    LC_ALL=C awk 'NF {
        if (NR>16 || length($0)>2048 || $0 !~ /^https:\/\/[A-Za-z0-9.-]+\// || $0 ~ /[[:space:][:cntrl:]]/) exit 1
        if (!seen[$0]++) print
    }'
)
key() { printf %s "$1" | sha256sum | cut -d " " -f1; }
# The caller's shell holds the open file description. Android mksh can
# close saved descriptors on exec, so pass each lock fd as stdin.
feed_flock() {
    if command -v flock >/dev/null 2>&1; then
        flock "$@" 0
        return
    fi
    for bb in /data/adb/ksu/bin/busybox /data/adb/magisk/busybox /data/adb/ap/bin/busybox; do
        if [ -x "$bb" ]; then "$bb" flock "$@" 0; return; fi
    done
    return 1
}
cache_generation_name() {
    case "$1" in .gen.*) ;; *) return 1 ;; esac
    suffix=${1#.gen.}
    case "$suffix" in *[!a-zA-Z0-9]*) return 1 ;; esac
    [ "${#suffix}" -eq 6 ]
}
remove_unused_generations() {
    keep=$1
    for candidate in "$cache_root"/.gen.*; do
        [ -d "$candidate" ] && [ ! -L "$candidate" ] || continue
        name=${candidate##*/}
        cache_generation_name "$name" || continue
        [ "$name" = "$keep" ] || rm -rf "$candidate"
    done
}
current_generation() {
    cache=$cache_root
    if [ -f "$cache_root/current" ]; then
        IFS= read -r generation < "$cache_root/current" || return 1
        cache_generation_name "$generation" || return 1
        cache=$cache_root/$generation
        [ -d "$cache" ] && [ ! -L "$cache" ] || return 1
    fi
}
open_snapshot() {
    [ -d "$cache_root" ] || return 0
    exec 8>"$cache_root/snapshot.lock" || return 1
    if [ "${1:-}" = wait ]; then
        # Boot reads can overlap the short publication rename; don't discard
        # a prepared payload on a transient collision. Never block on fetch.
        attempts=4
        until feed_flock -s -n <&8; do
            attempts=$((attempts - 1))
            [ "$attempts" -gt 0 ] || return 1
            sleep 0.05 || sleep 1
        done
    else
        feed_flock -s -n <&8 || return 1
    fi
    current_generation
}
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
    } END {if(!found) exit 42}'
}
hosts_http_rust_available() (
    helper=${0%/*}/bin/kagami-hosts-normalize
    [ "${KAGAMI_HOSTS_ENGINE:-legacy}" = rust ] &&
        [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
        command -v timeout >/dev/null 2>&1
)
hosts_http_rust() {
    timeout -k 1 3 "${0%/*}/bin/kagami-hosts-normalize" --http-cache-v1 "$@"
}
# Only store response validators safe to use in a later request header.
response_validator() {
    if hosts_http_rust_available; then
        hosts_http_rust validator
        return "$?"
    fi
    LC_ALL=C awk '
        /^HTTP\// { etag=""; modified=""; next }
        {
            line=$0
            sub(/\r$/, "", line)
            separator=index(line, ":")
            if (!separator) next
            name=tolower(substr(line, 1, separator-1))
            value=substr(line, separator+1)
            sub(/^[ \t]+/, "", value)
            sub(/[ \t]+$/, "", value)
            if (name=="etag" && length(value)<=512 && value ~ /^(W\/)?"[!#-~]*"$/)
                etag=value
            if (name=="last-modified" && value ~ /^[A-Z][a-z][a-z], [0-9][0-9] [A-Z][a-z][a-z] [0-9][0-9][0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9] GMT$/)
                modified=value
        }
        END {
            if (etag!="") print "ETag: " etag
            else if (modified!="") print "Last-Modified: " modified
        }'
}
cache_identity() { stat -c '%i:%s:%Y' "$1" 2>/dev/null; }
fetch() {
    url=$1; destination=$2; headers=$3
    shift 3
    if command -v curl >/dev/null 2>&1; then
        curl -q -gfsS --proto '=https' --proto-redir '=https' --connect-timeout 8 --max-time 60 \
            --max-filesize 33554432 -D "$headers" -w '%{http_code}:%{num_redirects}' \
            -o "$destination" "$@" -- "$url"
    else
        echo "HTTPS downloads require curl on this device." >&2
        return 1
    fi
}
download_failed() {
    if hosts_http_rust_available && rust_reason=$(hosts_http_rust failure "$1"); then
        case "$rust_reason" in
            timeout|http|invalid|disk|network) reason=$rust_reason; return 1 ;;
        esac
    fi
    case "$1" in
        28) reason=timeout ;;
        22|47) reason=http ;;
        63) reason=invalid ;;
        23|26) reason=disk ;;
        *) reason=network ;;
    esac
    return 1
}
# Run only the separately supplied module-relative helper. A nonzero
# result never transfers ownership of the cache candidate to Rust.
hosts_rust_candidate() (
    helper=${0%/*}/bin/kagami-hosts-normalize
    if [ ! -f "$helper" ] || [ ! -x "$helper" ] || [ -L "$helper" ] ||
        ! command -v timeout >/dev/null 2>&1; then
        exit 127
    fi
    rm -f "$2" || exit 1
    ulimit -f 16384 || exit 1
    timeout -k 1 "$3" "$helper" "$4" < "$1/raw" > "$2" 2>/dev/null
)
# Comparison mode never replaces the candidate produced by Awk and sort.
hosts_rust_shadow() (
    candidate=$1/rust-shadow.sorted
    result=failed
    if hosts_rust_candidate "$1" "$candidate" 10 --sorted; then
        if cmp -s "$candidate" "$1/sorted"; then
            result=match
        elif [ "$?" -eq 1 ]; then
            result=mismatch
        fi
    elif [ "$?" -eq 127 ] && [ ! -e "$candidate" ]; then
        result=unavailable
    fi
    rm -f "$candidate" || :
    printf 'Hosts Rust shadow: %s\n' "$result" >&2
)
stage_feed_rows() {
    # Rollout is explicit and local to this invocation. On first rejection,
    # stop trying Rust for this refresh and use the established transform.
    if [ "${KAGAMI_HOSTS_ENGINE:-legacy}" = rust ] &&
        [ "${hosts_rust_rejected:-0}" = 0 ]; then
        if hosts_rust_candidate "$1" "$1/rust-primary.sorted" 3 --feed-sort-v1 &&
            [ -s "$1/rust-primary.sorted" ] &&
            mv -f "$1/rust-primary.sorted" "$1/sorted"; then
            return 0
        fi
        hosts_rust_rejected=1
        rm -f "$1/rust-primary.sorted" || :
    fi
    # Keep normalization independent so parse errors are not masked by sort.
    (ulimit -f 131072 && normalize < "$1/raw" > "$1/rows") || return "$?"
    (ulimit -f 131072 && LC_ALL=C sort -u "$1/rows" > "$1/sorted") || return 1
    if [ "${KAGAMI_HOSTS_ENGINE:-legacy}" != rust ] &&
        [ "${KAGAMI_HOSTS_RUST_SHADOW:-0}" = 1 ] &&
        [ "${hosts_rust_shadowed:-0}" = 0 ]; then
        hosts_rust_shadowed=1
        hosts_rust_shadow "$1" || :
    fi
    return 0
}
exact_domains() (
    helper=${0%/*}/bin/kagami-hosts-normalize
    if [ "${KAGAMI_HOSTS_ENGINE:-legacy}" = rust ] &&
        [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
        command -v timeout >/dev/null 2>&1; then
        exec timeout -k 1 3 "$helper" --exact-domains-v1
    fi
    LC_ALL=C awk 'NF {
            h=tolower($0); if(length(h)>253 || h !~ /[.]/ || h ~ /^[0-9.]+$/) exit 1
            n=split(h,a,"[.]"); for(i=1;i<=n;i++) if(length(a[i])>63 || a[i]!~/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/) exit 1
            if(!seen[h]++) print h
        }'
)
conditional_response() {
    if hosts_http_rust_available && rust_decision=$(hosts_http_rust conditional "$1"); then
        case "$rust_decision" in
            check-identity|retry|continue) printf "%s\n" "$rust_decision"; return 0 ;;
        esac
    fi
    case "$1" in
        304:0) echo check-identity ;;
        3*:0) echo retry ;;
        *) echo continue ;;
    esac
}
same_feed_payload() {
    if hosts_http_rust_available; then
        if timeout -k 1 3 "${0%/*}/bin/kagami-hosts-normalize" --same-feed-v1 "$1" "$2" </dev/null; then
            return 0
        elif [ "$?" -eq 1 ]; then
            return 1
        fi
    fi
    cmp -s "$1" "$2"
}
refresh_source() {
    reason=disk
    source_url=$1; cached=$2; work=$3
    meta=$cached.validator
    validator=''
    identity=''
    # An old unmarked row set needs a fresh body, not only a 304.
    if { ! "$rust_generation" || [ -f "$cached.sorted" ]; } &&
        [ -s "$cached" ] && [ -r "$meta" ] && identity=$(cache_identity "$cached"); then
        {
            IFS= read -r saved_identity || saved_identity=''
            if [ "$identity" = "$saved_identity" ]; then
                validator=$(response_validator) || validator=''
            fi
        } < "$meta"
    fi
    case "$validator" in
        'ETag: '*) condition="If-None-Match: ${validator#ETag: }" ;;
        'Last-Modified: '*) condition="If-Modified-Since: ${validator#Last-Modified: }" ;;
        *) condition='' ;;
    esac
    rm -f "$work/raw" "$work/headers" || return 1
    result=''
    if [ -n "$condition" ]; then
        # Do not forward a validator to any redirect destination. If the
        # source now redirects, retry the download without that header.
        result=$(ulimit -f 65536; fetch "$source_url" "$work/raw" "$work/headers" -H "$condition") || { download_failed "$?"; return 1; }
        case "$(conditional_response "$result")" in
            check-identity)
                if [ -s "$cached" ] && [ "$(cache_identity "$cached")" = "$identity" ]; then
                    outcome=unchanged
                    return 0
                fi
                result='' ;;
            retry) result='' ;;
        esac
    fi
    if [ -z "$result" ]; then
        rm -f "$work/raw" "$work/headers" || return 1
        result=$(ulimit -f 65536; fetch "$source_url" "$work/raw" "$work/headers" -L) || { download_failed "$?"; return 1; }
    fi
    case "$result" in 200:*) ;; *) reason=http; return 1 ;; esac
    stage_feed_rows "$work" || {
        [ "$?" -ne 42 ] || reason=invalid
        return 1
    }
    if [ -f "$cached" ] && same_feed_payload "$work/sorted" "$cached"; then
        outcome=unchanged
        identity=$(cache_identity "$cached") || identity=''
    else
        mv -f "$work/sorted" "$cached" || return 1
        outcome=updated
        identity=$(cache_identity "$cached") || identity=''
    fi
    if [ ! -f "$cached.sorted" ]; then : > "$cached.sorted" || return 1; fi
    validator=''
    # The payload/validator identity stays paired even if refreshes overlap.
    if [ "$result" = 200:0 ] && [ -n "$identity" ]; then
        validator=$(response_validator < "$work/headers") || validator=''
    fi
    if [ -n "$validator" ]; then
        (printf '%s\n%s\n' "$identity" "$validator" > "$work/validator" &&
            mv -f "$work/validator" "$meta") || :
    else
        rm -f "$meta" || :
    fi
    return 0
}
hosts_generation_available() (
    helper=${0%/*}/bin/kagami-hosts-generation
    [ "${KAGAMI_HOSTS_ENGINE:-legacy}" = rust ] &&
        [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
        command -v timeout >/dev/null 2>&1
)
read_source_health() {
    case "$cache" in
        "$cache_root") health_generation=legacy ;;
        *) health_generation=${cache##*/} ;;
    esac
    if hosts_generation_available &&
        health=$(timeout -k 1 3 "${0%/*}/bin/kagami-hosts-generation" read-health "$cache_root" "$health_generation" "${1##*/}" </dev/null); then
        IFS=' ' read -r stamp checked succeeded outcome reason <<EOF
$health
EOF
    else
        stamp=0
        if [ -s "$1" ]; then stamp=$(stat -c %Y "$1" 2>/dev/null || echo 0); fi
        read_outcome "$1"
        read_times "$1"
    fi
}
read_outcome() {
    outcome=unknown
    reason=unknown
    if [ -f "$1.outcome" ]; then
        read -r outcome reason < "$1.outcome" || outcome=unknown
    fi
    case "$outcome" in updated|unchanged|failed) ;; *) outcome=unknown ;; esac
    case "$reason" in timeout|network|http|invalid|disk) ;; *) reason=unknown ;; esac
    [ "$outcome" = failed ] || reason=unknown
}
read_times() {
    checked=0
    succeeded=0
    if [ -f "$1.times" ]; then
        read -r checked succeeded < "$1.times" || :
    fi
    case "$checked" in ''|*[!0-9]*) checked=0 ;; esac
    case "$succeeded" in ''|*[!0-9]*) succeeded=0 ;; esac
}
case "${1:-}" in
    status)
        open_snapshot || exit 1
        cat "$base/hosts.count" 2>/dev/null || echo unknown
        cat "$base/hosts.hours" 2>/dev/null || echo 24
        if hosts_generation_available && [ -d "$cache_root" ]; then
            case "$cache" in
                "$cache_root") health_generation=legacy ;;
                *) health_generation=${cache##*/} ;;
            esac
            if health_rows=$(
                sources | while IFS= read -r url; do
                    printf '%s %s\n' "$(key "$url")" "$url"
                done | timeout -k 1 3 "${0%/*}/bin/kagami-hosts-generation" read-health-batch "$cache_root" "$health_generation" "${2:-}" 2>/dev/null
            ); then
                [ -z "$health_rows" ] || printf '%s\n' "$health_rows"
                exit 0
            fi
        fi
        sources | while IFS= read -r url; do
            file=$cache/$(key "$url")
            read_source_health "$file"
            case "${2:-}" in
                health-v3)
                    printf '%s %s %s %s %s %s\n' "$stamp" "$checked" "$succeeded" "$outcome" "$reason" "$url" ;;
                health-v2)
                    printf '%s %s %s %s\n' "$stamp" "$outcome" "$reason" "$url" ;;
                health-v1)
                    printf '%s %s %s\n' "$stamp" "$outcome" "$url" ;;
                *) printf '%s %s\n' "$stamp" "$url" ;;
            esac
        done ;;
    schedule)
        case "$2" in 0|6|12|24|48|168) ;; *) exit 1 ;; esac
        mkdir -p "$base"
        tmp=$(mktemp "$base/.hours.XXXXXX"); echo "$2" > "$tmp"; mv "$tmp" "$base/hosts.hours" ;;
    worker)
        if hosts_generation_available; then
            exec "${0%/*}/bin/kagami-hosts-generation" worker "$base" "${0%/*}"
        fi
        while [ -d "$base" ] && [ -d "${0%/*}" ] && [ ! -e "${0%/*}/disable" ] && [ ! -e "${0%/*}/remove" ]; do
            hours=$(cat "$base/hosts.hours" 2>/dev/null || echo 24)
            case "$hours" in 6|12|24|48|168)
                mode=$(head -n 1 "$base/hosts.settings" 2>/dev/null || echo off)
                if [ "$mode" != off ]; then
                    last=$(cat "$base/hosts.attempt" 2>/dev/null || echo 0)
                    now=$(date +%s)
                    if [ "$now" -lt "$last" ] || [ $((now-last)) -ge $((hours*3600)) ]; then
                        if ! sh "$0" refresh >/dev/null 2>&1 &&
                           [ -f "$base/diagnostic-logging.enabled" ]; then
                            echo 'Scheduled Hosts refresh failed.' >>"$base/daemon.log"
                        fi
                    fi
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
        printf '%s\n' "$2" | exact_domains > "$tmp" ||
            { echo "Enter one exact domain per line." >&2; exit 1; }
        mv "$tmp" "$file" ;;
    list) sources ;;
    save)
        mkdir -p "$base"
        tmp=$(mktemp "$base/.sources.XXXXXX")
        trap 'rm -f "$tmp"' EXIT
        printf '%s\n' "$2" | valid_sources > "$tmp" || { echo "Enter up to 16 HTTPS file URLs, one per line." >&2; exit 1; }
        mv -f "$tmp" "$base/hosts.sources" ;;
    refresh|retry)
        mkdir -p "$cache_root"
        exec 9>"$cache_root/refresh.lock"
        if ! feed_flock -x -n <&9; then
            echo 'Hosts refresh is busy or locking is unavailable.' >&2
            exit 75
        fi
        current_generation || exit 1
        previous=$cache
        generation_tool=${0%/*}/bin/kagami-hosts-generation
        rust_generation=false
        if hosts_generation_available; then
            rust_generation=true
        fi
        # Bound abandoned generations after process death even if the next
        # download fails. The writer lock is already held. If a reader is
        # taking a snapshot, wait until publication to collect the old tree.
        exec 8>"$cache_root/snapshot.lock"
        if feed_flock -x -n <&8; then
            if "$rust_generation"; then
                timeout -k 1 15 "$generation_tool" collect "$cache_root" || exit 1
            else
                remove_unused_generations "${previous##*/}"
            fi
        fi
        exec 8>&-
        tmp=$(mktemp -d "$cache_root/.download.XXXXXX")
        next=''
        trap '[ -z "$next" ] || rm -rf "$next"; rm -rf "$tmp"' EXIT
        sources > "$tmp/all"
        if [ "$1" = retry ]; then
            [ "$#" -eq 2 ] || exit 2
            grep -Fxq -e "$2" "$tmp/all" || exit 2
            read_outcome "$previous/$(key "$2")"
            [ "$outcome" = failed ] || exit 2
        else
            date +%s > "$tmp/attempt"
            mv "$tmp/attempt" "$base/hosts.attempt"
        fi
        next=$(mktemp -d "$cache_root/.gen.XXXXXX")
        failed=0
        hosts_rust_shadowed=0
        hosts_rust_rejected=0
        while IFS= read -r url; do
            hash=$(key "$url")
            [ "${#hash}" -eq 64 ] || exit 1
            file=$next/$hash
            # All payload and metadata are immutable once published. Link
            # unchanged files rather than copying the blocklist bytes.
            for extension in '' .validator .outcome .sorted .times; do
                from=$previous/$hash$extension
                [ ! -f "$from" ] || ln "$from" "$file$extension" || exit 1
            done
            [ "$1" != retry ] || [ "$2" = "$url" ] || continue
            outcome=unknown
            reason=unknown
            if ! refresh_source "$url" "$file" "$tmp"; then
                outcome=failed
                echo "Could not refresh Hosts source ($reason)" >&2
                failed=1
            fi
            if "$rust_generation"; then
                timeout -k 1 3 "$generation_tool" record-health "$cache_root" "${next##*/}" "$hash" "${tmp##*/}" "$outcome" "$reason" </dev/null || exit 1
            else
                printf '%s %s\n' "$outcome" "$reason" > "$tmp/outcome"
                mv -f "$tmp/outcome" "$file.outcome"
                read_times "$file"
                checked=$(date +%s)
                [ "$outcome" = failed ] || succeeded=$checked
                printf '%s %s\n' "$checked" "$succeeded" > "$tmp/times"
                mv -f "$tmp/times" "$file.times"
            fi
        done < "$tmp/all"
        # Readers hold this only while collecting leaf data or hard links;
        # downloads never hold it. One rename commits the complete generation.
        if "$rust_generation"; then
            generation=${next##*/}
            if [ "$failed" -ne 0 ]; then
                migration=$(timeout -k 1 3 "$generation_tool" guard-migration "$cache_root" "$generation" </dev/null) || exit 1
                case "$migration" in
                    retain) echo 'Keeping the old Hosts cache until a complete refresh succeeds.' >&2; exit 1 ;;
                    publish) ;;
                    *) exit 1 ;;
                esac
            fi
            # Sync immutable leaf data outside the reader lock.
            timeout -k 1 30 "$generation_tool" stage "$cache_root" "$generation" || exit 1
        else
            printf '%s\n' "${next##*/}" > "$tmp/current"
        fi
        exec 8>"$cache_root/snapshot.lock"
        feed_flock -x -n <&8 || { echo 'Hosts snapshot is busy.' >&2; exit 75; }
        # Disarm before the helper/rename: an interrupted helper may already
        # have switched the reader pointer to the new directory.
        next=''
        if "$rust_generation"; then
            timeout -k 1 15 "$generation_tool" publish "$cache_root" "$generation" || exit 1
            timeout -k 1 15 "$generation_tool" collect "$cache_root" ||
                echo 'Hosts cache cleanup deferred.' >&2
        else
            mv -f "$tmp/current" "$cache_root/current"
            IFS= read -r published < "$cache_root/current"
            remove_unused_generations "$published"
        fi
        exit "$failed" ;;
    append|assemble)
        action=$1
        output=${2:-}
        if [ "$action" = assemble ]; then
            [ "$#" -eq 2 ] && [ -n "$output" ] || exit 2
            helper=${0%/*}/bin/kagami-hosts-normalize
            [ "${KAGAMI_HOSTS_ENGINE:-legacy}" = rust ] &&
                [ -f "$helper" ] && [ -x "$helper" ] && [ ! -L "$helper" ] &&
                command -v timeout >/dev/null 2>&1 || exit 2
        elif [ ! -d "$cache_root" ]; then
            exit 0
        fi
        if [ -n "$output" ]; then
            # The prepare path passes an existing, private boot staging
            # directory. Never allow the privileged helper to write to an
            # arbitrary caller-selected path.
            case "$output" in "$base/run/.hosts-evidence."*) ;; *) exit 2 ;; esac
            suffix=${output##*.}
            [ "$output" = "$base/run/.hosts-evidence.$suffix" ] || exit 2
            case "$suffix" in ''|*[!a-zA-Z0-9]*) exit 2 ;; esac
            [ -d "$output" ] && [ ! -L "$output" ] || exit 2
            if [ "$action" = assemble ] && [ ! -d "$cache_root" ]; then
                exec timeout -k 1 15 "$helper" --prepare-hosts-v1 "$output" "$output/count" < /dev/null
            fi
            tmp=$output/feeds
            mkdir "$tmp"
        else
            tmp=$(mktemp -d "$cache_root/.snapshot.XXXXXX")
            trap 'rm -rf "$tmp"' EXIT
        fi
        open_snapshot wait || exit 1
        sources > "$tmp/list"
        merge=true
        set --
        source_index=0
        while IFS= read -r url; do
            source_index=$((source_index + 1))
            hash=$(key "$url")
            [ "${#hash}" -eq 64 ] || exit 1
            file=$cache/$hash
            if [ -f "$file" ]; then
                ln "$file" "$tmp/$hash" || exit 1
                if [ -n "$output" ]; then
                    origin=${url#https://}
                    origin=${origin%%/*}
                    case "$origin" in
                        ''|*[!A-Za-z0-9.-]*) ;;
                        *) printf '%s %s %s\n' "$source_index" "$origin" "$hash" >> "$tmp/sources" ;;
                    esac
                fi
                set -- "$@" "$tmp/$hash"
                [ -f "$file.sorted" ] || merge=false
            fi
        done < "$tmp/list"
        exec 8>&-
        stream_snapshot() {
            [ "$#" -gt 0 ] || return 0
            if "$merge" && [ "$#" -eq 1 ]; then
                cat "$1"
            elif "$merge" && LC_ALL=C sort -m -u /dev/null >/dev/null 2>&1; then
                LC_ALL=C sort -m -u "$@"
            else
                LC_ALL=C sort -u "$@"
            fi
        }
        if [ "$action" = append ]; then
            stream_snapshot "$@"
        elif "$merge" && [ "$#" -gt 0 ]; then
            # Merge, deduplicate and apply policy in one process. Rust checks
            # the sorted-marker assumption before the parent can publish.
            exec timeout -k 1 15 "$helper" --prepare-sorted-hosts-v1 "$output" "$output/count" "$@"
        else
            # Sort unmarked snapshots by raw C-locale record order in Rust.
            # The helper's budget result guarantees nothing was written yet.
            if [ "$#" -gt 0 ] && [ "$#" -le 32 ]; then
                if timeout -k 1 15 "$helper" --prepare-legacy-hosts-v1 "$output" "$output/count" "$@" </dev/null; then
                    exit 0
                else
                    [ "$?" -eq 42 ] || exit 1
                fi
            fi
            # Over-budget inputs retain the established external-sort path.
            (stream_snapshot "$@" && : > "$tmp/producer-ok") |
                timeout -k 1 15 "$helper" --prepare-hosts-v1 "$output" "$output/count" || exit 1
            [ -f "$tmp/producer-ok" ] || exit 1
            rm -f "$tmp/producer-ok"
        fi ;;
    *) exit 2 ;;
esac
