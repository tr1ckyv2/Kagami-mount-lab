// SPDX-License-Identifier: Apache-2.0
#![forbid(unsafe_code)]
use std::{
    collections::BTreeMap,
    env,
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::Path,
    process::{self, ExitCode},
};

const MAX_MODULES: usize = 256;
const MAX_ENTRIES: usize = 16_384;
const MAX_RECORD: u64 = 80_000;
const MAX_PROP: u64 = 8192;
type Inventory = BTreeMap<String, Entry>;

#[derive(PartialEq, Eq)]
struct Entry {
    version: String,
    state: &'static str,
}

struct Record {
    boot: String,
    current: Inventory,
    previous: Option<(String, Inventory)>,
}

fn invalid() -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        "invalid boot inventory evidence",
    )
}

fn valid_boot(boot: &str) -> bool {
    boot.len() == 36
        && boot
            .bytes()
            .all(|b| b == b'-' || b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn valid_shape(id: &str) -> bool {
    id.bytes()
        .next()
        .map_or(false, |b| b.is_ascii_alphanumeric())
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

fn version(raw: &[u8]) -> String {
    for row in raw.split(|b| *b == b'\n') {
        if let Some(v) = row.strip_prefix(b"versionCode=") {
            let v = v.strip_suffix(b"\r").unwrap_or(v);
            if !v.is_empty() && v.iter().all(u8::is_ascii_digit) {
                if v.len() > 12 {
                    break;
                }
                return String::from_utf8_lossy(v).into_owned();
            }
        }
    }
    "-".to_owned()
}

fn marker(dir: &Path, name: &str) -> io::Result<bool> {
    match fs::symlink_metadata(dir.join(name)) {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(e),
    }
}

fn scan(root: &Path) -> io::Result<Inventory> {
    if !fs::symlink_metadata(root)?.is_dir() {
        return Err(invalid());
    }
    let mut inventory = BTreeMap::new();
    for (index, child) in fs::read_dir(root)?.enumerate() {
        if index >= MAX_ENTRIES {
            return Err(invalid());
        }
        let child = child?;
        if !child.file_type()?.is_dir() {
            continue;
        }
        let Ok(id) = child.file_name().into_string() else {
            continue;
        };
        if !valid_shape(&id) {
            continue;
        }
        if id.len() > 128 {
            return Err(invalid());
        }
        let dir = child.path();
        let prop = dir.join("module.prop");
        match fs::symlink_metadata(&prop) {
            Ok(metadata) if metadata.is_file() => {}
            Ok(_) => continue,
            Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e),
        }
        if inventory.len() >= MAX_MODULES {
            return Err(invalid());
        }
        let mut raw = Vec::new();
        File::open(prop)?.take(MAX_PROP).read_to_end(&mut raw)?;
        let state = if marker(&dir, "remove")? {
            "removing"
        } else if marker(&dir, "disable")? {
            "disabled"
        } else if marker(&dir, "skip_mount")? {
            "skip_mount"
        } else {
            "enabled"
        };
        inventory.insert(
            id,
            Entry {
                version: version(&raw),
                state,
            },
        );
    }
    Ok(inventory)
}

fn boot_header(line: &str, marker: &str) -> io::Result<String> {
    let mut fields = line.split_ascii_whitespace();
    match (fields.next(), fields.next(), fields.next()) {
        (Some(head), Some(boot), None) if head == marker && valid_boot(boot) => Ok(boot.to_owned()),
        _ => Err(invalid()),
    }
}

fn read_inventory<'a>(lines: &mut impl Iterator<Item = &'a str>) -> io::Result<Inventory> {
    let mut entries = BTreeMap::new();
    for line in lines {
        if line == "@complete" {
            return Ok(entries);
        }
        let mut fields = line.split_ascii_whitespace();
        let (Some(id), Some(version), Some(state), None) =
            (fields.next(), fields.next(), fields.next(), fields.next())
        else {
            return Err(invalid());
        };
        if entries.len() >= MAX_MODULES
            || (id.len() > 128 || !valid_shape(id))
            || !(version == "-"
                || (version.len() <= 12 && version.bytes().all(|b| b.is_ascii_digit())))
        {
            return Err(invalid());
        }
        let state = match state {
            "enabled" => "enabled",
            "disabled" => "disabled",
            "removing" => "removing",
            "skip_mount" => "skip_mount",
            _ => return Err(invalid()),
        };
        if entries
            .insert(
                id.to_owned(),
                Entry {
                    version: version.to_owned(),
                    state,
                },
            )
            .is_some()
        {
            return Err(invalid());
        }
    }
    Err(invalid())
}

fn record(path: &Path) -> io::Result<Record> {
    let mut raw = String::new();
    File::open(path)?
        .take(MAX_RECORD + 1)
        .read_to_string(&mut raw)?;
    if raw.len() as u64 > MAX_RECORD {
        return Err(invalid());
    }
    let mut lines = raw.split_terminator('\n');
    let boot = boot_header(lines.next().ok_or_else(invalid)?, "@current")?;
    let current = read_inventory(&mut lines)?;
    let previous = match lines.next() {
        None => None,
        Some(line) => Some((boot_header(line, "@previous")?, read_inventory(&mut lines)?)),
    };
    if lines.next().is_some() {
        return Err(invalid());
    }
    Ok(Record {
        boot,
        current,
        previous,
    })
}

fn emit(file: &mut File, marker: &str, boot: &str, items: &Inventory) -> io::Result<()> {
    writeln!(file, "{marker} {boot}")?;
    for (id, item) in items {
        writeln!(file, "{id} {} {}", item.version, item.state)?;
    }
    writeln!(file, "@complete")
}

#[cfg(unix)]
fn capture(path: &Path, boot: &str, modules: &Path, old: Option<Record>) -> io::Result<()> {
    use std::os::unix::fs::OpenOptionsExt;
    if old.as_ref().map_or(false, |r| r.boot == boot) {
        return Ok(());
    }
    let current = scan(modules)?;
    let tmp = path.with_file_name(format!(".boot-inventory.rust-{}", process::id()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&tmp)?;
    let result = (|| {
        emit(&mut file, "@current", boot, &current)?;
        if let Some(previous) = old {
            emit(&mut file, "@previous", &previous.boot, &previous.current)?;
        }
        file.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

fn compare(boot: &str, modules: &Path, record: Option<Record>) -> io::Result<()> {
    let no_baseline = r#"{"schema":1,"status":"no_baseline"}"#;
    let Some(record) = record else {
        println!("{no_baseline}");
        return Ok(());
    };
    let now = scan(modules)?;
    let baseline = if record.boot == boot {
        record.previous.map(|(_, old)| old)
    } else {
        Some(record.current)
    };
    let Some(old) = baseline else {
        println!("{no_baseline}");
        return Ok(());
    };
    let added = now.keys().filter(|id| !old.contains_key(*id)).count();
    let changed = now
        .iter()
        .filter(|(id, info)| old.get(*id).map_or(false, |before| before != *info))
        .count();
    let removed = old.keys().filter(|id| !now.contains_key(*id)).count();
    println!(
        r#"{{"schema":1,"status":"observed","added":{added},"changed":{changed},"removed":{removed}}}"#
    );
    Ok(())
}

#[cfg(unix)]
fn run() -> io::Result<()> {
    let mut args = env::args_os().skip(1);
    let operation = args.next().ok_or_else(invalid)?;
    let base = args.next().ok_or_else(invalid)?;
    let modules = args.next().ok_or_else(invalid)?;
    let boot = args
        .next()
        .and_then(|b| b.into_string().ok())
        .ok_or_else(invalid)?;
    if args.next().is_some()
        || !valid_boot(&boot)
        || (operation != "capture" && operation != "compare")
    {
        return Err(invalid());
    }
    let base = Path::new(&base);
    let modules = Path::new(&modules);
    if operation == "capture" && !fs::symlink_metadata(base)?.is_dir() {
        return Err(invalid());
    }
    let path = base.join("boot-inventory.v1");
    let prior = match fs::symlink_metadata(&path) {
        Ok(m) if m.is_file() => Some(record(&path)?),
        Ok(_) if operation == "compare" => None,
        Ok(_) => return Err(invalid()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(e) => return Err(e),
    };
    if operation == "capture" {
        capture(&path, &boot, modules, prior)
    } else {
        compare(&boot, modules, prior)
    }
}

#[cfg(unix)]
fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => {
            eprintln!("Boot inventory evidence unavailable.");
            ExitCode::from(1)
        }
    }
}

#[cfg(not(unix))]
fn main() -> ExitCode {
    ExitCode::from(1)
}
