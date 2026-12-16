// SPDX-License-Identifier: Apache-2.0
use std::{mem::MaybeUninit, os::raw::c_char};

#[repr(C)]
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct StorageNumbers {
    total: u64,
    used: u64,
    avail: u64,
    percent: u32,
    measured: u32,
}

fn calculate(blocks: u64, free_blocks: u64, block_size: u64) -> StorageNumbers {
    // Preserve the existing C++ unsigned arithmetic and floor division.
    let total = blocks.wrapping_mul(block_size);
    let avail = free_blocks.wrapping_mul(block_size);
    let used = total.saturating_sub(avail);
    StorageNumbers {
        total,
        used,
        avail,
        percent: used.wrapping_mul(100).checked_div(total).unwrap_or(0) as u32,
        measured: 1,
    }
}

fn wide(value: impl Into<u64>) -> u64 {
    value.into()
}

/// Query only the path already selected by the C++ storage command.
///
/// # Safety
/// A non-null `target` must reference a readable, NUL-terminated string
/// for the duration of this call.
#[no_mangle]
pub unsafe extern "C" fn kagami_read_storage_numbers(target: *const c_char) -> StorageNumbers {
    if target.is_null() {
        return StorageNumbers::default();
    }
    let mut stats = MaybeUninit::<libc::statvfs>::uninit();
    // SAFETY: the caller guarantees the path; stats is writable storage for
    // statvfs and may only be read after the syscall reports success.
    if unsafe { libc::statvfs(target, stats.as_mut_ptr()) } != 0 {
        return StorageNumbers::default();
    }
    let stats = unsafe { stats.assume_init() };
    calculate(
        wide(stats.f_blocks),
        wide(stats.f_bavail),
        wide(stats.f_frsize),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expected_unsigned_math_for_empty_reserved_and_wrapped_capacity() {
        assert_eq!(
            calculate(100, 67, 4096),
            StorageNumbers {
                total: 409_600,
                avail: 274_432,
                used: 135_168,
                percent: 33,
                measured: 1
            },
        );
        assert_eq!(calculate(0, 10, 4096).percent, 0);
        assert_eq!(calculate(10, 20, 4096).used, 0);
        assert_eq!(calculate(3, 1, 1).percent, 66);
        assert_eq!(calculate(u64::MAX, 0, 2).total, u64::MAX - 1);
        assert_eq!(calculate(u64::MAX, 0, 1).percent, 0);
    }
}
