// SPDX-License-Identifier: MIT
#![forbid(unsafe_code)]
use std::{
    collections::VecDeque,
    env,
    fs::OpenOptions,
    io::{self, Read, Seek, SeekFrom, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    process::ExitCode,
};

mod diagnostic_fields;
mod webui;

const MAX_BYTES: u64 = 512 * 1024;
const MAX_LINES: usize = 1200;
const MAX_EVENTS: usize = 160;
const SEVERITY: [&str; 3] = ["ERROR", "INFO", "WARN"];
const AREA: [&str; 8] = [
    "apk",
    "dns",
    "file_lock",
    "hosts",
    "kernel_module",
    "mount",
    "other",
    "recovery",
];

fn contains(line: &[u8], word: &[u8]) -> bool {
    line.windows(word.len()).any(|part| part == word)
}

fn contains_folded(line: &[u8], word: &[u8]) -> bool {
    let Some((first, suffix)) = word.split_first() else {
        return true;
    };
    let upper = first.to_ascii_uppercase();
    let lower = first.to_ascii_lowercase();
    let Some(starts) = line.len().checked_sub(suffix.len()) else {
        return false;
    };
    line[..starts].iter().enumerate().any(|(index, byte)| {
        (*byte == lower || *byte == upper)
            && line[index + 1..index + 1 + suffix.len()].eq_ignore_ascii_case(suffix)
    })
}

fn any(line: &[u8], words: &[&[u8]]) -> bool {
    words.iter().any(|word| contains_folded(line, word))
}

fn separated(line: &[u8], head: &[u8], tail: &[u8]) -> bool {
    line.windows(head.len() + 1 + tail.len()).any(|window| {
        window[..head.len()].eq_ignore_ascii_case(head)
            && window[head.len() + 1..].eq_ignore_ascii_case(tail)
    })
}

fn classify(line: &[u8]) -> usize {
    if any(line, &[b"flock", b"bad file descriptor"]) {
        2
    } else if contains_folded(line, b"hosts") {
        3
    } else if contains_folded(line, b"dns") {
        1
    } else if any(line, &[b"finit_module", b"[lkm]"]) {
        4
    } else if any(line, &[b"bootloop", b"recovery"]) {
        7
    } else if contains_folded(line, b"apk") {
        0
    } else if contains_folded(line, b"mount") {
        5
    } else {
        6
    }
}

fn reason(line: &[u8]) -> &'static str {
    if contains_folded(line, b"bad file descriptor") {
        "bad_file_descriptor"
    } else if any(line, &[b"permission denied", b"operation not permitted"]) {
        "permission_denied"
    } else if separated(line, b"read", b"only file system") {
        "read_only_filesystem"
    } else if contains_folded(line, b"no space left") {
        "no_space"
    } else if any(line, &[b"not found", b"no such file"]) {
        "missing_file"
    } else if any(line, &[b"timed out", b"timeout"]) {
        "timeout"
    } else if contains_folded(line, b"resource busy") {
        "busy"
    } else if separated(line, b"input", b"output error") {
        "io_error"
    } else {
        "unspecified"
    }
}

fn timestamp(line: &[u8]) -> &str {
    let Some(remainder) = line.strip_prefix(b"early-boot +") else {
        return "-";
    };
    let seconds = remainder.iter().take_while(|b| b.is_ascii_digit()).count();
    if !(1..=12).contains(&seconds) || remainder.get(seconds) != Some(&b'.') {
        return "-";
    }
    let fraction = remainder[seconds + 1..]
        .iter()
        .take_while(|b| b.is_ascii_digit())
        .count();
    if !(1..=12).contains(&fraction) {
        return "-";
    }
    std::str::from_utf8(&line[..b"early-boot +".len() + seconds + 1 + fraction]).unwrap_or("-")
}

struct Window {
    bytes: Vec<u8>,
    start: usize,
    clipped: bool,
}

fn window(path: &Path) -> io::Result<Window> {
    if !std::fs::symlink_metadata(path)?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut handle = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)?;
    let metadata = handle.metadata()?;
    if !metadata.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let size = metadata.len();
    let base = size.saturating_sub(MAX_BYTES);
    let mut incomplete_first = false;
    if base > 0 {
        handle.seek(SeekFrom::Start(base - 1))?;
        let mut prior = [0u8];
        handle.read_exact(&mut prior)?;
        incomplete_first = prior[0] != b'\n';
    }
    let mut bytes = Vec::with_capacity((size - base) as usize);
    handle.take(size - base).read_to_end(&mut bytes)?;
    if bytes.len() as u64 != size - base {
        return Err(io::ErrorKind::UnexpectedEof.into());
    }
    let start = if incomplete_first {
        bytes
            .iter()
            .position(|&c| c == b'\n')
            .map_or(bytes.len(), |i| i + 1)
    } else {
        0
    };
    Ok(Window {
        bytes,
        start,
        clipped: base > 0,
    })
}

fn recent_lines(raw: &[u8]) -> (&[u8], bool) {
    let raw = raw.strip_suffix(b"\n").unwrap_or(raw);
    let mut before_limit = 0;
    for (offset, &byte) in raw.iter().enumerate().rev() {
        if byte == b'\n' {
            before_limit += 1;
            if before_limit == MAX_LINES {
                return (&raw[offset + 1..], false);
            }
        }
    }
    (raw, before_limit + 1 < MAX_LINES)
}

fn summarize(input: Window, mut output: impl Write) -> io::Result<()> {
    let (raw, fewer_than_limit) = recent_lines(&input.bytes[input.start..]);
    let mut counts = [[0_u16; 8]; 3];
    let mut events = VecDeque::with_capacity(MAX_EVENTS);
    for line in raw.split(|b| *b == b'\n') {
        let sev = if contains(line, b"[ERROR]") {
            0
        } else if contains(line, b"[WARN]") {
            2
        } else if contains(line, b"[INFO]") {
            1
        } else {
            continue;
        };
        let area = classify(line);
        counts[sev][area] += 1;
        if sev != 1 {
            if events.len() == MAX_EVENTS {
                events.pop_front();
            }
            events.push_back((timestamp(line), sev, area, reason(line)));
        }
    }
    for (severity, cells) in counts.iter().enumerate() {
        for (area, count) in cells.iter().enumerate().filter(|(_, n)| **n != 0) {
            writeln!(output, "{} {}={count}", SEVERITY[severity], AREA[area])?;
        }
    }
    if input.clipped && fewer_than_limit {
        writeln!(output, "Log window limited by byte budget.")?;
    }
    writeln!(output, "Recent warning/error sequence (up to 160):")?;
    for (when, sev, area, why) in events {
        writeln!(output, "{when} {} {} {why}", SEVERITY[sev], AREA[area])?;
    }
    output.flush()
}

fn main() -> ExitCode {
    let mut args = env::args_os().skip(1);
    let Some(path) = args.next() else {
        eprintln!("Usage: kagami-log-summary LOG");
        return ExitCode::from(2);
    };
    if let Some(mode @ ("--diagnostic-fields-v1" | "--diagnostic-value-v1")) = path.to_str() {
        let Some(choice) = args.next().filter(|_| args.next().is_none()) else {
            return ExitCode::from(2);
        };
        return ExitCode::from(u8::from(
            diagnostic_fields::scan(mode, &choice, io::stdin().lock(), io::stdout().lock())
                .is_err(),
        ));
    }
    if args.next().is_some() {
        eprintln!("Usage: kagami-log-summary LOG");
        return ExitCode::from(2);
    }
    let result = match path.to_str() {
        Some("--webui-snapshot-v1") => Some(webui::render(io::stdin().lock(), io::stdout().lock())),
        Some("--webui-timing-v1") => Some(webui::timing(io::stdin().lock(), io::stdout().lock())),
        Some("--webui-events-v1") => Some(webui::events(io::stdin().lock(), io::stdout().lock())),
        _ => None,
    };
    if let Some(result) = result {
        return ExitCode::from(u8::from(result.is_err()));
    }
    match window(Path::new(&path)).and_then(|window| summarize(window, io::stdout().lock())) {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => {
            eprintln!("Log summary unavailable.");
            ExitCode::from(1)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backwards_selection_matches_full_count_on_boundaries() {
        for count in [0, 1, 2, 1198, 1199, 1200, 1201, 1202, 9999] {
            for separator in [b"\n".as_slice(), b"\r\n", b"\n\n"] {
                for final_separator in [false, true] {
                    let mut input = Vec::new();
                    for i in 0..count {
                        if i != 0 {
                            input.extend_from_slice(separator);
                        }
                        input.extend_from_slice(i.to_string().as_bytes());
                    }
                    if final_separator {
                        input.extend_from_slice(separator);
                    }
                    let raw = input.strip_suffix(b"\n").unwrap_or(&input);
                    let old_count = if raw.is_empty() {
                        0
                    } else {
                        raw.split(|&b| b == b'\n').count()
                    };
                    let expected: Vec<_> = raw
                        .split(|&b| b == b'\n')
                        .skip(old_count.saturating_sub(MAX_LINES))
                        .collect();
                    let (selected, fewer) = recent_lines(&input);
                    assert_eq!(fewer, old_count < MAX_LINES);
                    assert_eq!(
                        selected.split(|&b| b == b'\n').collect::<Vec<_>>(),
                        expected
                    );
                }
            }
        }
    }

    #[test]
    fn clipped_notice_preserves_exact_threshold_and_event_order() {
        let row = b"[INFO] hosts update\n";
        for (info, notices) in [(1197, true), (1198, false), (1199, false)] {
            let mut raw = row.repeat(info);
            raw.extend_from_slice(b"early-boot +10.0 [WARN] hosts timed out\n");
            raw.extend_from_slice(b"early-boot +10.1 [ERROR] DNS not found\n");
            let mut out = Vec::new();
            summarize(
                Window {
                    bytes: raw,
                    start: 0,
                    clipped: true,
                },
                &mut out,
            )
            .unwrap();
            let out = String::from_utf8(out).unwrap();
            assert_eq!(out.contains("Log window limited by byte budget."), notices);
            assert!(out.contains(&format!("INFO hosts={}", info.min(1198))));
            assert!(out.ends_with(
                "early-boot +10.0 WARN hosts timeout\nearly-boot +10.1 ERROR dns missing_file\n"
            ));
        }
    }

    #[test]
    fn matches_are_ascii_only_and_preserve_priority_and_single_byte_gap() {
        let mut text =
            b"early-boot +1.0 [WARN] aPk MoUnT HoSTS FLoCk: TiMeOuT; OPERATION NOT PERMITTED\n"
                .to_vec();
        text.extend_from_slice(b"[ERROR] FiniT_MoDuLe: READ\xffONLY FILE SYSTEM\n");
        text.extend_from_slice(b"[WARN] DNS: INPUT/OUTPUT ERROR\n");
        text.extend_from_slice(b"[WARN] mount: input//output error\n");
        text.extend_from_slice(b"[WARN] ho\xc5\xbfts: timeout\n");
        text.extend_from_slice(b"[info] ignored lowercase severity\n");
        let mut out = Vec::new();
        summarize(
            Window {
                bytes: text,
                start: 0,
                clipped: false,
            },
            &mut out,
        )
        .unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            concat!(
                "ERROR kernel_module=1\n",
                "WARN dns=1\nWARN file_lock=1\nWARN mount=1\nWARN other=1\n",
                "Recent warning/error sequence (up to 160):\n",
                "early-boot +1.0 WARN file_lock permission_denied\n",
                "- ERROR kernel_module read_only_filesystem\n",
                "- WARN dns io_error\n",
                "- WARN mount unspecified\n",
                "- WARN other timeout\n",
            )
        );
    }
}
