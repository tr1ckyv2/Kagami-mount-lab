// SPDX-License-Identifier: Apache-2.0
//! Ordinary partition suggestions backed by existing mount observations.
//! No namespace switching, mount calls, configuration writes or file reads.
use super::{borrowed, Bytes};
use std::{
    collections::{BTreeSet, HashMap},
    ffi::OsStr,
    fs, io,
    os::unix::ffi::OsStrExt,
    path::{Component, Path, PathBuf},
    time::{Duration, Instant},
};

const MAX_PATH: usize = 4096;
const MAX_MOUNTS: usize = 65_536;
const MAX_MODULES: usize = 4096;
const MAX_CONFIGURED: usize = 1024;
const MAX_ENTRIES: usize = 65_536;
const MAX_SUGGESTIONS: usize = 4096;
type Result<T> = std::result::Result<T, i32>;
type Emit = extern "C" fn(*mut libc::c_void, *const u8, usize, u8);

#[repr(C)]
struct MountRecord {
    root: Bytes,
    path: Bytes,
    source: Bytes,
}

fn missing(error: &io::Error) -> bool {
    matches!(error.raw_os_error(), Some(libc::ENOENT | libc::ENOTDIR))
}

fn errno(error: io::Error) -> i32 {
    error.raw_os_error().unwrap_or(libc::EIO)
}

fn component(name: &[u8]) -> bool {
    (1..=255).contains(&name.len())
        && name != b"."
        && name != b".."
        && name
            .iter()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn canonical_dir(path: &Path, anchor: Option<&Path>) -> Result<Option<PathBuf>> {
    match fs::metadata(path) {
        Ok(meta) if meta.is_dir() => {}
        Ok(_) => return Ok(None),
        Err(error) if missing(&error) => return Ok(None),
        Err(error) => return Err(errno(error)),
    }
    match fs::canonicalize(path) {
        Ok(real) if anchor.map_or(false, |root| !real.starts_with(root)) => Ok(None),
        Ok(real) => Ok(Some(real)),
        Err(error) if missing(&error) => Ok(None),
        Err(error) => Err(errno(error)),
    }
}

fn relative(path: &Path) -> Option<&Path> {
    let relative = path.strip_prefix("/").ok()?;
    let mut parts = relative.components();
    (matches!(parts.next(), Some(Component::Normal(_)))
        && parts.all(|part| matches!(part, Component::Normal(_))))
    .then_some(relative)
}

fn check(deadline: Instant) -> Result<()> {
    if Instant::now() >= deadline {
        Err(libc::ETIMEDOUT)
    } else {
        Ok(())
    }
}

struct Search {
    root: PathBuf,
    anchor: PathBuf,
    targets: BTreeSet<PathBuf>,
    supported: HashMap<Vec<u8>, bool>,
    suggestions: BTreeSet<Vec<u8>>,
    visited: usize,
    deadline: Instant,
}

impl Search {
    fn supported(&mut self, name: &[u8]) -> Result<bool> {
        if !component(name) {
            return Ok(false);
        }
        if let Some(&found) = self.supported.get(name) {
            return Ok(found);
        }
        let candidate = self.root.join(OsStr::from_bytes(name));
        let matched = canonical_dir(&candidate, Some(&self.anchor))?
            .map_or(false, |dir| self.targets.contains(&dir));
        self.supported.insert(name.to_vec(), matched);
        Ok(matched)
    }

    fn pile(&mut self, payload: &Path, module: &Path) -> Result<()> {
        let Some(dir) = canonical_dir(payload, Some(module))? else {
            return Ok(());
        };
        for entry in fs::read_dir(dir).map_err(errno)? {
            check(self.deadline)?;
            self.visited += 1;
            if self.visited > MAX_ENTRIES {
                return Err(libc::EOVERFLOW);
            }
            let entry = entry.map_err(errno)?;
            let name = entry.file_name();
            let name = name.as_bytes();
            if self.suggestions.contains(name) || !self.supported(name)? {
                continue;
            }
            let Some(payload) = canonical_dir(&entry.path(), Some(module))? else {
                continue;
            };
            let nonempty = fs::read_dir(payload)
                .map_err(errno)?
                .next()
                .transpose()
                .map_err(errno)?
                .is_some();
            if nonempty {
                if self.suggestions.len() >= MAX_SUGGESTIONS {
                    return Err(libc::EOVERFLOW);
                }
                self.suggestions.insert(name.to_vec());
            }
        }
        Ok(())
    }

    fn scan(&mut self, root: &Path, modules: &[Bytes]) -> Result<()> {
        for module in modules {
            check(self.deadline)?;
            let id = unsafe { borrowed(module.data, module.len, 255).map_err(|_| libc::EINVAL)? };
            if !component(id) {
                continue;
            }
            let path = root.join(OsStr::from_bytes(id));
            let Some(module) = canonical_dir(&path, Some(root))? else {
                continue;
            };
            // The existing module.prop presence check reads metadata only.
            let prop = module.join("module.prop");
            let prop_path = match fs::canonicalize(prop) {
                Ok(path) if path.starts_with(&module) => path,
                Ok(_) => continue,
                Err(error) if missing(&error) => continue,
                Err(error) => return Err(errno(error)),
            };
            if !fs::metadata(prop_path).map_err(errno)?.is_file() {
                continue;
            }
            self.pile(&module, &module)?;
            self.pile(&module.join("system"), &module)?;
        }
        Ok(())
    }
}

unsafe fn bytes(value: &Bytes, max: usize) -> Result<&[u8]> {
    unsafe { borrowed(value.data, value.len, max).map_err(|_| libc::EINVAL) }
}

/// # Safety
/// All nonempty arrays and nested slices must remain readable for this call.
/// The callback receives only temporary borrowed strings and must not unwind.
#[no_mangle]
unsafe extern "C" fn kagami_discover_readonly_partitions(
    root: Bytes,
    system: Bytes,
    records: *const MountRecord,
    record_count: usize,
    modules: *const Bytes,
    module_count: usize,
    configured: *const Bytes,
    configured_count: usize,
    emit: Emit,
    context: *mut libc::c_void,
) -> i32 {
    let run = || -> Result<()> {
        let deadline = Instant::now() + Duration::from_secs(10);
        let root = Path::new(OsStr::from_bytes(unsafe { bytes(&root, MAX_PATH)? }));
        let system = Path::new(OsStr::from_bytes(unsafe { bytes(&system, MAX_PATH)? }));
        let records =
            unsafe { borrowed(records, record_count, MAX_MOUNTS).map_err(|_| libc::EOVERFLOW)? };
        let modules =
            unsafe { borrowed(modules, module_count, MAX_MODULES).map_err(|_| libc::EOVERFLOW)? };
        let configured = unsafe {
            borrowed(configured, configured_count, MAX_CONFIGURED).map_err(|_| libc::EOVERFLOW)?
        };
        // Keep the supplied lookup path (e.g. /proc/1/root) for every probe.
        // A canonical name is for comparison only, not a replacement for
        // the caller's observed namespace view.
        let anchor = canonical_dir(system, None)?.ok_or(libc::ENOENT)?;
        let mut targets = BTreeSet::new();
        for record in records {
            check(deadline)?;
            if unsafe { bytes(&record.root, MAX_PATH)? } != b"/" {
                continue;
            }
            let source = unsafe { bytes(&record.source, MAX_PATH)? };
            if !source.starts_with(b"/dev/block/") && source != b"/dev/root" {
                continue;
            }
            let path = Path::new(OsStr::from_bytes(unsafe { bytes(&record.path, MAX_PATH)? }));
            let Some(relative) = relative(path) else {
                continue;
            };
            if let Some(target) = canonical_dir(&system.join(relative), Some(&anchor))? {
                targets.insert(target);
            }
        }
        let mut search = Search {
            root: system.to_path_buf(),
            anchor,
            targets,
            supported: HashMap::new(),
            suggestions: BTreeSet::new(),
            visited: 0,
            deadline,
        };
        let mut invalid = BTreeSet::new();
        for config in configured {
            check(deadline)?;
            let name = unsafe { bytes(config, MAX_PATH)? };
            if !search.supported(name)? {
                invalid.insert(name);
            }
        }
        if !modules.is_empty() {
            if let Some(dir) = canonical_dir(root, None)? {
                search.scan(&dir, modules)?;
            }
        }
        check(deadline)?;
        for name in &search.suggestions {
            emit(context, name.as_ptr(), name.len(), 0);
        }
        for name in invalid {
            emit(context, name.as_ptr(), name.len(), 1);
        }
        Ok(())
    };
    match std::panic::catch_unwind(run) {
        Ok(Ok(())) => 0,
        Ok(Err(error)) => error,
        Err(_) => libc::EIO,
    }
}
