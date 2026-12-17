// SPDX-License-Identifier: MIT
use super::{invalid, open};
use std::{
    fs::{File, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
    process::{Command, Stdio},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const POLL: Duration = Duration::from_secs(300);
const RETRY_DELAY: Duration = Duration::from_secs(300);

fn read_setting<T>(mut input: impl Read, parse: impl FnOnce(&str) -> T) -> Option<T> {
    let mut bytes = [0; 129];
    let mut len = 0;
    while len < bytes.len() {
        match input.read(&mut bytes[len..]) {
            Ok(0) => return std::str::from_utf8(&bytes[..len]).ok().map(parse),
            Ok(n) => len += n,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return None,
        }
    }
    None
}

fn read_small<T>(path: &Path, parse: impl FnOnce(&str) -> T) -> Option<T> {
    read_setting(open(path, false).ok()?, parse)
}

fn hosts_enabled(mut input: impl Read) -> bool {
    // Only the backend header controls scheduling. The following saved Hosts
    // rows can be up to 16 KiB and do not belong to this decision.
    const MAX_HEADER: usize = 128;
    let mut bytes = [0; MAX_HEADER + 1];
    let mut len = 0;
    let header = loop {
        if len == bytes.len() {
            return false;
        }
        match input.read(&mut bytes[len..]) {
            Ok(0) => break &bytes[..len],
            Ok(n) => {
                if let Some(offset) = bytes[len..len + n].iter().position(|&byte| byte == b'\n') {
                    let end = len + offset + 1;
                    if end > MAX_HEADER {
                        return false;
                    }
                    break &bytes[..end];
                }
                len += n;
            }
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => return false,
        }
    };
    std::str::from_utf8(header)
        .ok()
        .and_then(|text| text.lines().next())
        .map_or(false, |mode| !mode.is_empty() && mode != "off")
}

fn active(base: &Path, module: &Path) -> bool {
    let unmarked = |marker: &str| {
        matches!(
            module.join(marker).symlink_metadata(),
            Err(error) if error.kind() == io::ErrorKind::NotFound
        )
    };
    base.is_dir() && module.is_dir() && unmarked("disable") && unmarked("remove")
}

fn interval(source: Option<&str>) -> Option<u64> {
    match source.unwrap_or("24").trim_end_matches('\n') {
        "6" => Some(6 * 3600),
        "12" => Some(12 * 3600),
        "24" => Some(24 * 3600),
        "48" => Some(48 * 3600),
        "168" => Some(168 * 3600),
        _ => None,
    }
}

fn attempt(path: &Path) -> u64 {
    read_small(path, |s| s.trim_end_matches('\n').parse().ok())
        .flatten()
        .unwrap_or(0)
}

fn due(now: u64, last: u64, interval: u64) -> bool {
    now < last || now.saturating_sub(last) >= interval
}

fn take_lock(base: &Path) -> io::Result<Option<File>> {
    let description = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .custom_flags(0o404000) // O_NOFOLLOW | O_NONBLOCK on Linux/Android.
        .open(base.join("hosts.worker.lock"))?;
    if !description.metadata()?.is_file() {
        return Err(invalid());
    }
    // flock locks the inherited open description via fd 0, just as the shell
    // refresh lock does. The Rust worker keeps its copy open until exit.
    for binary in [
        "flock",
        "/data/adb/ksu/bin/busybox",
        "/data/adb/magisk/busybox",
        "/data/adb/ap/bin/busybox",
    ] {
        let mut locker = Command::new(binary);
        if binary != "flock" {
            locker.arg("flock");
        }
        let result = locker
            .args(["-x", "-n", "0"])
            .stdin(Stdio::from(description.try_clone()?))
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        match result {
            Ok(status) => return Ok(status.success().then_some(description)),
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        }
    }
    Err(io::Error::new(
        io::ErrorKind::NotFound,
        "Hosts worker lock unavailable",
    ))
}

#[derive(Default)]
struct Retry {
    pending: Option<(u64, Instant)>,
}

impl Retry {
    fn take_when_due(&mut self, last: u64, now: Instant) -> bool {
        match self.pending {
            Some((observed, _)) if last != observed => {
                self.pending = None;
                false
            }
            Some((_, deadline)) if now >= deadline => {
                self.pending = None;
                true
            }
            _ => false,
        }
    }
}

pub fn run(base: &Path, module: &Path) -> io::Result<()> {
    if !active(base, module) {
        return Ok(());
    }
    let Some(_lock) = take_lock(base)? else {
        return Ok(());
    };
    let script = module.join("hosts-feeds.sh");
    let hours_path = base.join("hosts.hours");
    let settings_path = base.join("hosts.settings");
    let attempt_path = base.join("hosts.attempt");
    let mut retry = Retry::default();
    while active(base, module) {
        let scheduled = read_small(&hours_path, |s| interval(Some(s)))
            .unwrap_or_else(|| interval(None))
            .filter(|_| {
                open(&settings_path, false)
                    .map(hosts_enabled)
                    .unwrap_or(false)
            });
        if let Some(interval) = scheduled {
            let wall = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |t| t.as_secs());
            let last = attempt(&attempt_path);
            let is_retry = retry.take_when_due(last, Instant::now());
            if (is_retry || due(wall, last, interval)) && active(base, module) {
                let status = Command::new("sh")
                    .arg(&script)
                    .arg("refresh")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()?;
                match status.code() {
                    Some(0 | 75) => (),
                    _ => {
                        if !is_retry {
                            let refreshed = attempt(&attempt_path);
                            if refreshed != 0 && refreshed != last {
                                retry.pending = Some((refreshed, Instant::now() + RETRY_DELAY));
                            }
                        }
                        if base.join("diagnostic-logging.enabled").is_file() {
                            if let Ok(mut log) = OpenOptions::new()
                                .create(true)
                                .append(true)
                                .mode(0o600)
                                .custom_flags(0o404000)
                                .open(base.join("daemon.log"))
                            {
                                let _ = writeln!(log, "Scheduled Hosts refresh failed.");
                            }
                        }
                    }
                }
            }
        } else {
            retry.pending = None;
        }
        if active(base, module) {
            thread::sleep(POLL);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stack_read_preserves_full_file_utf8_and_exact_limit() {
        let parse = |s: &str| s.lines().next().unwrap_or_default().to_string();
        let mut data = b"6\n".to_vec();
        data.resize(128, b' ');
        assert_eq!(read_setting(data.as_slice(), parse).as_deref(), Some("6"));
        data.push(b' ');
        assert!(read_setting(data.as_slice(), parse).is_none());
        assert!(read_setting(&b"6\n\xff"[..], parse).is_none());
        assert_eq!(read_setting(&b"24"[..], parse).as_deref(), Some("24"));
        assert_eq!(read_setting(&b"0\n"[..], |s| interval(Some(s))), Some(None));
    }

    #[test]
    fn hosts_schedule_reads_only_the_bounded_backend_header() {
        let mut large = b"overlay\r\n".to_vec();
        for _ in 0..300 {
            large.extend_from_slice(b"0.0.0.0 manual.fixture.invalid\n");
        }
        assert!(hosts_enabled(large.as_slice()));
        // Match the prior UTF-8/str::lines() interpretation on every
        // previously accepted short header, including a bare CR at EOF.
        for valid in [
            b"overlay".as_slice(),
            b"magic\n",
            b"kasumi\r\n",
            b"overlay\n\xff",
            b"on\n",
            b"off\r",
        ] {
            assert!(hosts_enabled(valid));
        }
        for inactive in [
            b"".as_slice(),
            b"\n",
            b"off\r\n",
            b"off\nkeep.invalid",
            b"\xffoverlay\n",
        ] {
            assert!(!hosts_enabled(inactive));
        }
        assert!(hosts_enabled(vec![b'x'; 128].as_slice()));
        assert!(!hosts_enabled(vec![b'x'; 129].as_slice()));
        let mut overlong = vec![b'x'; 128];
        overlong.push(b'\n');
        assert!(!hosts_enabled(overlong.as_slice()));
    }

    #[test]
    fn interval_and_clock_rollback() {
        assert_eq!(interval(None), Some(86_400));
        assert_eq!(interval(Some("6\n")), Some(21_600));
        assert_eq!(interval(Some("0")), None);
        assert_eq!(interval(Some("garbage")), None);
        assert!(!due(25_599, 4_000, 21_600));
        assert!(due(25_600, 4_000, 21_600));
        assert!(due(3_999, 4_000, 21_600));
    }

    #[test]
    fn retry_is_delayed_consumed_and_cancelled_by_manual_refresh() {
        let now = Instant::now();
        let mut retry = Retry {
            pending: Some((42, now + RETRY_DELAY)),
        };
        assert!(!retry.take_when_due(42, now));
        assert!(retry.take_when_due(42, now + RETRY_DELAY));
        assert!(!retry.take_when_due(42, now + RETRY_DELAY));
        retry.pending = Some((42, now + RETRY_DELAY));
        assert!(!retry.take_when_due(43, now + RETRY_DELAY));
        assert!(retry.pending.is_none());
    }
}
