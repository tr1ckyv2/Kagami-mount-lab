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

fn read_small(path: &Path) -> Option<String> {
    let mut text = String::new();
    open(path, false)
        .ok()?
        .take(129)
        .read_to_string(&mut text)
        .ok()?;
    (text.len() <= 128).then_some(text)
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

fn attempt(base: &Path) -> u64 {
    read_small(&base.join("hosts.attempt"))
        .and_then(|s| s.trim_end_matches('\n').parse().ok())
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
    let mut retry = Retry::default();
    while active(base, module) {
        let setting = read_small(&base.join("hosts.hours"));
        let enabled = read_small(&base.join("hosts.settings")).map_or(
            false,
            |s| matches!(s.lines().next(), Some(mode) if !mode.is_empty() && mode != "off"),
        );
        if let Some(interval) = interval(setting.as_deref()).filter(|_| enabled) {
            let wall = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_or(0, |t| t.as_secs());
            let last = attempt(base);
            let is_retry = retry.take_when_due(last, Instant::now());
            if (is_retry || due(wall, last, interval)) && active(base, module) {
                let status = Command::new("sh")
                    .arg(&script)
                    .arg("refresh")
                    .stdin(Stdio::null())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .status()?;
                let refreshed = attempt(base);
                match status.code() {
                    Some(0 | 75) => (),
                    _ => {
                        if !is_retry && refreshed != 0 && refreshed != last {
                            retry.pending = Some((refreshed, Instant::now() + RETRY_DELAY));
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
