#![forbid(unsafe_code)]

use std::fs::{self, File};
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

const REQUIRED: [&str; 5] = [
    "CMakeLists.txt",
    "module.yaml",
    "module/module.prop",
    "tools/webui/package-lock.json",
    "LICENSE",
];
const MAX_METADATA_BYTES: u64 = 1024 * 1024;

#[derive(Debug)]
struct Check {
    name: &'static str,
    status: &'static str,
    detail: &'static str,
}

fn check(name: &'static str, pass: bool, detail: &'static str) -> Check {
    Check {
        name,
        status: if pass { "pass" } else { "fail" },
        detail,
    }
}

fn read_metadata(path: &Path) -> io::Result<String> {
    let mut data = String::new();
    File::open(path)?
        .take(MAX_METADATA_BYTES + 1)
        .read_to_string(&mut data)?;
    if data.len() as u64 > MAX_METADATA_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "source metadata exceeds 1 MiB",
        ));
    }
    Ok(data)
}

fn property_fields(data: &str) -> (Option<&str>, Option<&str>) {
    // The Python source-health reader, unlike the native display scanner,
    // uses splitlines() and the last declaration for each exact key.
    let (mut id, mut version) = (None, None);
    for line in data.split([
        '\n', '\r', '\x0b', '\x0c', '\x1c', '\x1d', '\x1e', '\u{0085}', '\u{2028}', '\u{2029}',
    ]) {
        match line.split_once('=') {
            Some(("id", value)) => id = Some(value),
            Some(("version", value)) => version = Some(value),
            _ => {}
        }
    }
    (id, version)
}

fn manifest_id(data: &str) -> Option<&str> {
    let whitespace = |c: char| c.is_whitespace() || matches!(c, '\x1c'..='\x1f');
    // Mirror the legacy check rather than claiming full YAML parsing.
    let mut position = 0;
    for line in data.split_inclusive('\n') {
        let candidate = &data[position..];
        position += line.len();
        if let Some(tail) = candidate.strip_prefix("id:") {
            let value = tail.trim_start_matches(whitespace);
            let end = value
                .find(|c| c == '#' || whitespace(c))
                .unwrap_or(value.len());
            if end != 0 {
                return Some(&value[..end]);
            }
        }
    }
    None
}

fn release_version(value: Option<&str>) -> bool {
    let Some(rest) = value.and_then(|value| value.strip_prefix('v')) else {
        return false;
    };
    let mut parts = rest.split('.');
    (0..3).all(|_| {
        parts.next().map_or(false, |part| {
            !part.is_empty() && part.bytes().all(|byte| byte.is_ascii_digit())
        })
    }) && parts.next().is_none()
}

fn inspect(root: &Path) -> io::Result<Vec<Check>> {
    let mut checks: Vec<_> = REQUIRED
        .iter()
        .map(|&name| check(name, root.join(name).is_file(), "Required source file"))
        .collect();
    if checks[1].status == "pass" && checks[2].status == "pass" {
        let properties = read_metadata(&root.join(REQUIRED[2]))?;
        let manifest = read_metadata(&root.join(REQUIRED[1]))?;
        let (id, version) = property_fields(&properties);
        let manifest = manifest.replace("\r\n", "\n").replace('\r', "\n");
        let declared = manifest_id(&manifest);
        checks.push(check(
            "module identity",
            declared.is_some() && declared == id,
            "Manifest and module.prop must agree",
        ));
        checks.push(check(
            "release version",
            release_version(version),
            "Expected vX.Y.Z",
        ));
    }
    let submodule = root.join("third_party/lkmloader");
    let present = submodule.is_dir() && fs::read_dir(submodule)?.next().transpose()?.is_some();
    checks.push(Check {
        name: "lkmloader checkout",
        status: if present { "pass" } else { "unmeasured" },
        detail: "Submodule files required for full build",
    });
    Ok(checks)
}

fn render(checks: &[Check], elapsed_ms: f64, mut out: impl Write) -> io::Result<()> {
    write!(out, "{{\"schema_version\":1,\"checks\":[")?;
    for (index, row) in checks.iter().enumerate() {
        if index != 0 {
            write!(out, ",")?;
        }
        // All strings below come from fixed literals, not checkout contents.
        write!(
            out,
            "{{\"name\":\"{}\",\"status\":\"{}\",\"detail\":\"{}\"}}",
            row.name, row.status, row.detail
        )?;
    }
    writeln!(out, "],\"elapsed_ms\":{elapsed_ms:.3}}}")?;
    out.flush()
}

fn run() -> io::Result<bool> {
    let mut args = std::env::args_os().skip(1);
    let root = match (args.next(), args.next(), args.next()) {
        (Some(flag), Some(path), None) if flag == "--root" => PathBuf::from(path),
        _ => {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "expected --root PATH",
            ))
        }
    };
    let start = Instant::now();
    let checks = inspect(&root)?;
    render(
        &checks,
        start.elapsed().as_secs_f64() * 1000.0,
        io::stdout().lock(),
    )?;
    Ok(checks.iter().all(|row| row.status != "fail"))
}

fn main() -> ExitCode {
    match run() {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::from(1),
        Err(error) => {
            eprintln!("kagami-source-health: {error}");
            ExitCode::from(2)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metadata_keys_are_untrimmed_and_last_wins() {
        assert_eq!(
            property_fields("id=old\r\nid=new\u{2028} id=x\nversion=v1.2.3"),
            (Some("new"), Some("v1.2.3"))
        );
    }

    #[test]
    fn uses_first_matching_id() {
        assert_eq!(
            manifest_id(" id: ignored\nid:#ignore\nid: expected # note\nid: other"),
            Some("expected")
        );
        assert_eq!(manifest_id("id:\n\t example # comment"), Some("example"));
        assert_eq!(manifest_id("id:fold#comment\n"), Some("fold"));
    }

    #[test]
    fn parses_three_ascii_digit_groups() {
        for good in ["v0.00.123", "v1.2.3"] {
            assert!(release_version(Some(good)));
        }
        for bad in [
            "1.2.3",
            "v1.2.3.4",
            "v1.2.",
            "v1.2.3 ",
            "v1.2.3-rc",
            "v١.٢.٣",
        ] {
            assert!(!release_version(Some(bad)));
        }
    }
}
