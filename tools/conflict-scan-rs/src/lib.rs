// SPDX-License-Identifier: Apache-2.0
//! Ordinary, read-only module conflict preview. Never opens payload files.
#![deny(unsafe_op_in_unsafe_fn)]
mod backend_preview;
mod boot_status;
mod boot_timing;
mod cleanup_preview;
mod live_counts;
mod log_rotation;
mod module_metadata;
mod partition_discovery;
mod storage_summary;
use std::{
    collections::{btree_map::Entry, BTreeMap, BTreeSet},
    ffi::OsStr,
    fs::{self, File, OpenOptions},
    io,
    os::unix::{ffi::OsStrExt, fs::OpenOptionsExt, io::AsRawFd},
    path::{Component, Path, PathBuf},
    slice,
    time::{Duration, Instant},
};

const MAX_MODULES: usize = 4096;
const MAX_PARTS: usize = 32;
const MAX_ENTRIES: usize = 250_000;
const MAX_INDEX_BYTES: usize = 64 * 1024 * 1024;
const MAX_BYTES: usize = 4 * 1024 * 1024;
const MAX_DEPTH: usize = 64;
const MAX_PATH: usize = 4096;
const FAILED: i32 = 1;
const TIMEOUT: i32 = 124;
type Result<T> = std::result::Result<T, i32>;
type Owners<'a> = BTreeMap<String, Vec<&'a str>>;

fn available(deadline: Instant) -> Result<()> {
    if Instant::now() >= deadline {
        Err(TIMEOUT)
    } else {
        Ok(())
    }
}

fn folder(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_DIRECTORY | libc::O_NONBLOCK)
        .open(path)
}

fn fd_path(file: &File) -> PathBuf {
    PathBuf::from(format!("/proc/self/fd/{}", file.as_raw_fd()))
}

fn absolute_folder(path: &Path, deadline: Instant) -> Result<File> {
    let mut components = path.components();
    if components.next() != Some(Component::RootDir) {
        return Err(FAILED);
    }
    let mut dir = folder(Path::new("/")).map_err(|_| FAILED)?;
    for (depth, part) in components.enumerate() {
        if depth >= MAX_DEPTH {
            return Err(FAILED);
        }
        let Component::Normal(part) = part else {
            return Err(FAILED);
        };
        available(deadline)?;
        dir = folder(&fd_path(&dir).join(part)).map_err(|_| FAILED)?;
    }
    Ok(dir)
}

struct Scan<'a> {
    owners: Owners<'a>,
    entries: usize,
    indexed_path_bytes: usize,
    deadline: Instant,
}

impl<'a> Scan<'a> {
    fn visit(&mut self, dir: &File, target: &mut String, id: &'a str, depth: usize) -> Result<()> {
        available(self.deadline)?;
        if depth == MAX_DEPTH {
            return Err(FAILED);
        }
        let base = fd_path(dir);
        for entry in fs::read_dir(&base).map_err(|_| FAILED)? {
            available(self.deadline)?;
            self.entries += 1;
            if self.entries > MAX_ENTRIES {
                return Err(FAILED);
            }
            let entry = entry.map_err(|_| FAILED)?;
            let kind = entry.file_type().map_err(|_| FAILED)?;
            if !(kind.is_dir() || kind.is_file() || kind.is_symlink()) {
                continue;
            }
            let name = entry.file_name();
            let name = name.to_str().ok_or(FAILED)?;
            let shared = target.len();
            if shared + name.len() + 1 > MAX_PATH {
                return Err(FAILED);
            }
            target.push('/');
            target.push_str(name);
            if kind.is_dir() {
                // A child fd pins the directory; even a rename or a symlink
                // swap cannot turn the next descent into an unrelated path.
                let child = folder(&base.join(name)).map_err(|_| FAILED)?;
                self.visit(&child, target, id, depth + 1)?;
            } else {
                match self.owners.entry(target.clone()) {
                    Entry::Vacant(slot) => {
                        self.indexed_path_bytes += target.len();
                        if self.indexed_path_bytes > MAX_INDEX_BYTES {
                            return Err(FAILED);
                        }
                        slot.insert(vec![id]);
                    }
                    Entry::Occupied(mut slot) => {
                        let list = slot.get_mut();
                        if list.last().copied() != Some(id) {
                            list.push(id)
                        }
                    }
                }
            }
            target.truncate(shared);
        }
        Ok(())
    }

    fn scan_module(&mut self, module: &Module<'a>, parts: &[&str]) -> Result<()> {
        let dir = absolute_folder(module.path, self.deadline)?;
        let base = fd_path(&dir);
        for part in parts {
            available(self.deadline)?;
            let child = match folder(&base.join(part)) {
                Ok(child) => child,
                Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                Err(_) => return Err(FAILED),
            };
            let mut target = String::from("/");
            target.push_str(part);
            self.visit(&child, &mut target, module.id, 0)?;
        }
        Ok(())
    }
}

fn append(out: &mut String, bytes: &str) -> Result<()> {
    if bytes.len() > MAX_BYTES - out.len() {
        return Err(FAILED);
    }
    out.push_str(bytes);
    Ok(())
}

fn quoted(out: &mut String, text: &str) -> Result<()> {
    append(out, "\"")?;
    let mut offset = 0;
    for (i, c) in text.char_indices() {
        if c == '"' || c == '\\' || c < '\u{20}' {
            append(out, &text[offset..i])?;
            let code = match c {
                '"' => "\\\"",
                '\\' => "\\\\",
                '\n' => "\\n",
                '\r' => "\\r",
                '\t' => "\\t",
                c => {
                    append(out, &format!("\\u{:04x}", u32::from(c)))?;
                    offset = i + 1;
                    continue;
                }
            };
            append(out, code)?;
            offset = i + 1;
        }
    }
    append(out, &text[offset..])?;
    append(out, "\"")
}

fn row(out: &mut String, file: &str, modules: &[&str]) -> Result<()> {
    append(out, "{\"file\":")?;
    quoted(out, file)?;
    append(out, ",\"modules\":[")?;
    for (i, module) in modules.iter().enumerate() {
        if i != 0 {
            append(out, ",")?
        }
        quoted(out, module)?;
    }
    append(out, "]")
}

fn report(owners: Owners<'_>, deadline: Instant) -> Result<String> {
    let mut groups = BTreeMap::<&str, Vec<&str>>::new();
    let mut out = String::from("[");
    for (file, ids) in &owners {
        available(deadline)?;
        if ids.len() > 1 {
            if out.len() > 1 {
                append(&mut out, ",")?
            }
            row(&mut out, file, ids)?;
            append(&mut out, "}")?;
        }
        for (i, _) in file.rmatch_indices('/') {
            if i == 0 {
                break;
            }
            let prefix = &file[..i];
            if owners.contains_key(prefix) {
                groups.entry(prefix).or_default().push(file);
                break;
            }
        }
    }
    for (parent, children) in groups {
        available(deadline)?;
        if out.len() > 1 {
            append(&mut out, ",")?
        }
        row(&mut out, parent, &owners[parent])?;
        append(&mut out, ",\"descendants\":[")?;
        for (n, child) in children.iter().enumerate() {
            available(deadline)?;
            if n != 0 {
                append(&mut out, ",")?
            }
            row(&mut out, child, &owners[*child])?;
            append(&mut out, "}")?;
        }
        append(&mut out, "]}")?;
    }
    append(&mut out, "]\n")?;
    Ok(out)
}

struct Module<'a> {
    path: &'a Path,
    id: &'a str,
}

#[repr(C)]
pub struct Bytes {
    data: *const u8,
    len: usize,
}

#[repr(C)]
pub struct Root {
    id: Bytes,
    path: Bytes,
}

type Emit = extern "C" fn(*mut libc::c_void, *const u8, usize);

unsafe fn borrowed<'a, T>(data: *const T, size: usize, max: usize) -> Result<&'a [T]> {
    if size > max {
        return Err(FAILED);
    }
    if size == 0 {
        return Ok(&[]);
    }
    if data.is_null() {
        return Err(FAILED);
    }
    // SAFETY: required by the synchronous C ABI caller for nonempty inputs.
    Ok(unsafe { slice::from_raw_parts(data, size) })
}

/// # Safety
/// The caller must supply readable arrays and nested byte slices for the
/// duration of this synchronous call, and a callback which cannot unwind.
#[no_mangle]
pub unsafe extern "C" fn kagami_report_file_conflicts(
    roots: *const Root,
    root_count: usize,
    parts: *const Bytes,
    part_count: usize,
    budget_ms: u64,
    emit: Emit,
    context: *mut libc::c_void,
) -> i32 {
    if budget_ms == 0 {
        return TIMEOUT;
    }
    let deadline = Instant::now() + Duration::from_millis(budget_ms.min(10_000));
    let run = || -> Result<()> {
        let roots = unsafe { borrowed(roots, root_count, MAX_MODULES)? };
        let parts = unsafe { borrowed(parts, part_count, MAX_PARTS)? };
        let mut modules = Vec::with_capacity(roots.len());
        for root in roots {
            let id = unsafe { borrowed(root.id.data, root.id.len, 128)? };
            let path = unsafe { borrowed(root.path.data, root.path.len, MAX_PATH)? };
            let id = std::str::from_utf8(id).map_err(|_| FAILED)?;
            if id.is_empty() || path.contains(&0) {
                return Err(FAILED);
            }
            modules.push(Module {
                id,
                path: Path::new(OsStr::from_bytes(path)),
            });
        }
        modules.sort_unstable_by_key(|m| m.id);
        let mut checked_parts = BTreeSet::new();
        for part in parts {
            let bytes = unsafe { borrowed(part.data, part.len, 128)? };
            let name = std::str::from_utf8(bytes).map_err(|_| FAILED)?;
            if name.is_empty()
                || !name
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            {
                return Err(FAILED);
            }
            checked_parts.insert(name);
        }
        let parts = checked_parts.into_iter().collect::<Vec<_>>();
        let mut scan = Scan {
            owners: BTreeMap::new(),
            deadline,
            entries: 0,
            indexed_path_bytes: 0,
        };
        for module in &modules {
            scan.scan_module(module, &parts)?;
        }
        let json = report(scan.owners, deadline)?;
        available(deadline)?;
        emit(context, json.as_ptr(), json.len());
        Ok(())
    };
    match std::panic::catch_unwind(run) {
        Ok(Ok(())) => 0,
        Ok(Err(code)) => code,
        Err(_) => FAILED,
    }
}
