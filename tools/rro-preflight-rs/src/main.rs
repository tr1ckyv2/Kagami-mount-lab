// SPDX-License-Identifier: Apache-2.0
#![forbid(unsafe_code)]
use roxmltree::{Document, ParsingOptions};
use std::{
    env,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
    process::ExitCode,
};

const MAX_BYTES: u64 = 1024 * 1024;
const ANDROID: &str = "http://schemas.android.com/apk/res/android";
const USAGE: &str = "Usage: kagami-rro-preflight MANIFEST [--observed FILE] [--expect enabled|disabled] [--include-packages]";

struct Declaration {
    package: String,
    target: String,
    target_name: bool,
    resources_map: bool,
}

fn read(path: &Path) -> io::Result<String> {
    if !fs::metadata(path)?.is_file() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    let mut raw = String::new();
    File::open(path)?
        .take(MAX_BYTES + 1)
        .read_to_string(&mut raw)?;
    if raw.len() as u64 > MAX_BYTES {
        return Err(io::ErrorKind::InvalidData.into());
    }
    if raw.starts_with('\u{feff}') {
        raw.drain(..'\u{feff}'.len_utf8());
    }
    Ok(raw)
}

fn package_name(input: &str) -> bool {
    input.split('.').all(|part| {
        let mut bytes = part.bytes();
        bytes.next().map_or(false, |b| b.is_ascii_alphabetic())
            && bytes.all(|b| b.is_ascii_alphanumeric() || b == b'_')
    })
}

fn whitespace(c: char) -> bool {
    c.is_whitespace() || ('\u{1c}'..='\u{1f}').contains(&c)
}

fn declaration(source: &str) -> Result<Option<Declaration>, ()> {
    // Match the historical explicit DTD rejection (including declaration-like
    // text in comments). The parser separately leaves DTD support disabled.
    for candidate in source
        .match_indices("<!")
        .map(|(i, _)| source[i + 2..].trim_start_matches(whitespace))
    {
        if ["DOCTYPE", "ENTITY"].iter().any(|name| {
            candidate
                .get(..name.len())
                .map_or(false, |head| head.eq_ignore_ascii_case(name))
                && candidate[name.len()..]
                    .chars()
                    .next()
                    .map_or(true, |c| !(c.is_alphanumeric() || c == '_'))
        }) {
            return Err(());
        }
    }
    let doc = Document::parse_with_options(
        source,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 100_000,
        },
    )
    .map_err(|_| ())?;
    let root = doc.root_element();
    if !(root.has_tag_name("manifest") && root.tag_name().namespace().is_none()) {
        return Err(());
    }
    let mut overlays = root
        .children()
        .filter(|n| n.has_tag_name("overlay") && n.tag_name().namespace().is_none());
    let Some(overlay) = overlays.next() else {
        return Ok(None);
    };
    if overlays.next().is_some() {
        return Err(());
    }
    let mut apps = root
        .children()
        .filter(|n| n.has_tag_name("application") && n.tag_name().namespace().is_none());
    let app = apps.next().ok_or(())?;
    if apps.next().is_some() || app.attribute((ANDROID, "hasCode")) != Some("false") {
        return Err(());
    }
    let package = root
        .attribute("package")
        .filter(|v| package_name(v))
        .ok_or(())?;
    let target = overlay
        .attribute((ANDROID, "targetPackage"))
        .filter(|v| package_name(v))
        .ok_or(())?;
    Ok(Some(Declaration {
        package: package.to_owned(),
        target: target.to_owned(),
        target_name: overlay
            .attribute((ANDROID, "targetName"))
            .map_or(false, |v| !v.is_empty()),
        resources_map: overlay
            .attribute((ANDROID, "resourcesMap"))
            .map_or(false, |v| !v.is_empty()),
    }))
}

fn observed_status(snapshot: &str, declared: &Declaration) -> &'static str {
    let mut header = None;
    let mut seen = None;
    for line in snapshot.split([
        '\n', '\r', '\x0b', '\x0c', '\x1c', '\x1d', '\x1e', '\u{0085}', '\u{2028}', '\u{2029}',
    ]) {
        let line = line.trim_matches(whitespace);
        if line.is_empty() {
            continue;
        }
        if package_name(line) {
            header = Some(line);
            continue;
        }
        let Some(target) = header else {
            return "unmeasured";
        };
        let Some(mark) = line.get(..3) else {
            return "unmeasured";
        };
        let state = match mark {
            "[X]" | "[x]" => "enabled",
            "[ ]" => "disabled",
            "---" => "unavailable",
            _ => return "unmeasured",
        };
        let rest = &line[3..];
        let package = rest.trim_start_matches(whitespace);
        if rest.len() == package.len() || package.is_empty() || package.chars().any(whitespace) {
            return "unmeasured";
        }
        if package == declared.package {
            let value = if target == declared.target {
                state
            } else {
                "different_target"
            };
            if seen.map_or(false, |old| old != value) {
                return "unmeasured";
            }
            seen = Some(value);
        }
    }
    seen.unwrap_or(if header.is_some() {
        "not_listed"
    } else {
        "unmeasured"
    })
}

#[derive(Default)]
struct Args {
    manifest: Option<PathBuf>,
    observed: Option<PathBuf>,
    expected: Option<&'static str>,
    include_packages: bool,
}

fn args() -> Result<Args, ()> {
    let mut opts = Args::default();
    let mut positionals_only = false;
    let mut args = env::args_os().skip(1);
    while let Some(arg) = args.next() {
        if !positionals_only && arg == "--" {
            positionals_only = true;
        } else if !positionals_only && arg == "--include-packages" {
            opts.include_packages = true;
        } else if !positionals_only && arg == "--observed" && opts.observed.is_none() {
            opts.observed = Some(args.next().ok_or(())?.into());
        } else if !positionals_only && arg == "--expect" && opts.expected.is_none() {
            opts.expected = Some(
                match args.next().and_then(|s| s.into_string().ok()).as_deref() {
                    Some("enabled") => "enabled",
                    Some("disabled") => "disabled",
                    _ => return Err(()),
                },
            );
        } else if opts.manifest.is_none()
            && (positionals_only || !arg.to_string_lossy().starts_with('-'))
        {
            opts.manifest = Some(arg.into());
        } else {
            return Err(());
        }
    }
    if opts.manifest.is_none() || (opts.expected.is_some() && opts.observed.is_none()) {
        return Err(());
    }
    Ok(opts)
}

fn main() -> ExitCode {
    if env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--help")) {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    let Ok(opts) = args() else {
        eprintln!("{USAGE}");
        return ExitCode::from(2);
    };
    let parsed = read(opts.manifest.as_deref().expect("validated args"))
        .map_err(|_| ())
        .and_then(|text| declaration(&text));
    let mut observed = "unmeasured";
    let mut extra = String::new();
    let status = match parsed {
        Err(()) => "invalid",
        Ok(None) => "not_rro",
        Ok(Some(ref declared)) => {
            if let Some(raw) = opts.observed.as_deref().and_then(|path| read(path).ok()) {
                observed = observed_status(&raw, declared);
            }
            extra = format!(
                ",\n  \"target_name_declared\": {},\n  \"resources_map_declared\": {}",
                declared.target_name, declared.resources_map
            );
            if opts.include_packages {
                // package_name only permits ASCII letters, digits, '_' and '.'.
                extra.push_str(&format!(
                    ",\n  \"package\": \"{}\",\n  \"target_package\": \"{}\"",
                    declared.package, declared.target
                ));
            }
            "declared_rro"
        }
    };
    let comparison = match opts.expected {
        Some(expected)
            if matches!(
                observed,
                "enabled" | "disabled" | "unavailable" | "different_target"
            ) =>
        {
            if expected == observed {
                "matches"
            } else {
                "differs"
            }
        }
        _ => "unmeasured",
    };
    let expected = opts
        .expected
        .map_or_else(|| "null".into(), |v| format!("\"{v}\""));
    println!("{{\n  \"schema_version\": 1,\n  \"kind\": \"kagami-rro-preflight\",\n  \"declaration\": \"{status}\",\n  \"observed\": \"{observed}\",\n  \"expected\": {expected},\n  \"comparison\": \"{comparison}\"{extra}\n}}");
    ExitCode::from(u8::from(status == "invalid"))
}
