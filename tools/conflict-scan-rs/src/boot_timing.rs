// SPDX-License-Identifier: Apache-2.0
use super::Bytes;
use std::{
    ffi::OsStr,
    fs::File,
    io::{self, BufReader, Read},
    os::unix::ffi::OsStrExt,
    path::Path,
    slice,
};

#[repr(C)]
#[derive(Debug, Default, PartialEq, Eq)]
pub struct BootTiming {
    phases_valid: u32,
    scan_valid: u32,
    apks: u32,
    hosts: u32,
    mount: u32,
    scan: u32,
}

fn whitespace(byte: u8) -> bool {
    matches!(byte, b' ' | 9..=13)
}

fn token(input: &mut impl Iterator<Item = io::Result<u8>>, cap: usize) -> Option<Vec<u8>> {
    let mut output = Vec::new();
    for byte in input {
        let byte = byte.ok()?;
        if whitespace(byte) {
            if !output.is_empty() {
                break;
            }
            continue;
        }
        if output.len() == cap {
            return None;
        }
        output.push(byte);
    }
    (!output.is_empty()).then_some(output)
}

fn read_timing<const N: usize>(source: impl Read, boot: &[u8]) -> Option<[u32; N]> {
    if boot.is_empty() {
        return None;
    }
    let mut input = BufReader::new(source).bytes();
    if token(&mut input, boot.len())? != boot {
        return None;
    }
    let mut values = [0; N];
    for value in &mut values {
        let raw = token(&mut input, 6)?;
        if !raw.iter().all(u8::is_ascii_digit) {
            return None;
        }
        *value = std::str::from_utf8(&raw).ok()?.parse().ok()?;
        if *value > 600_000 {
            return None;
        }
    }
    for byte in input {
        if !whitespace(byte.ok()?) {
            return None;
        }
    }
    Some(values)
}

fn collect(run: &Path, boot: &[u8]) -> BootTiming {
    let Some([apks, hosts, mount]) = File::open(run.join("mount-times"))
        .ok()
        .and_then(|file| read_timing::<3>(file, boot))
    else {
        return BootTiming::default();
    };
    let scan = File::open(run.join("module-scan-time"))
        .ok()
        .and_then(|file| read_timing::<1>(file, boot))
        .map(|[value]| value);
    BootTiming {
        phases_valid: 1,
        scan_valid: u32::from(scan.is_some()),
        apks,
        hosts,
        mount,
        scan: scan.unwrap_or(0),
    }
}

unsafe fn view(value: &Bytes) -> Option<&[u8]> {
    if value.len == 0 || value.len > super::MAX_PATH || value.data.is_null() {
        return None;
    }
    // SAFETY: The FFI caller keeps the input alive for this call.
    let data = unsafe { slice::from_raw_parts(value.data, value.len) };
    (!data.contains(&0)).then_some(data)
}

/// # Safety
/// Both views must point to readable, live slices for this call.
#[no_mangle]
pub unsafe extern "C" fn kagami_read_boot_timing(run: Bytes, boot: Bytes) -> BootTiming {
    let (Some(run), Some(boot)) = (unsafe { view(&run) }, unsafe { view(&boot) }) else {
        return BootTiming::default();
    };
    collect(Path::new(OsStr::from_bytes(run)), boot)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_existing_fields_and_rejects_previous_boot_interpretation() {
        let phases = |raw: &[u8]| read_timing::<3>(raw, b"current");
        assert_eq!(
            phases(b"\ncurrent\x0b0 000015 600000\r\n"),
            Some([0, 15, 600_000])
        );
        for raw in [
            b"prior 0 15 1".as_slice(),
            b"current 0 15 600001",
            b"current 0 15 0000000",
            b"current +0 15 1",
            b"current 0 15 1 unexpected",
            b"current 0 15",
        ] {
            assert_eq!(phases(raw), None);
        }
        assert_eq!(
            read_timing::<1>(b"current 0".as_slice(), b"current"),
            Some([0])
        );
    }
}
