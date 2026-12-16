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

#[no_mangle]
pub extern "C" fn kagami_full_allocation_capacity(
    bytes: u64,
    block_size: u64,
    free_blocks: u64,
) -> u32 {
    let Some(whole) = bytes.checked_div(block_size) else {
        return 0; // Unknown.
    };
    // For size 1 the remainder is zero; otherwise the quotient has
    // room for the round-up. No block count or capacity multiplication.
    let required = whole + u64::from(bytes % block_size != 0);
    if required <= free_blocks {
        1
    } else {
        2
    }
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
    fn allocation_estimate_preserves_unknown_exact_and_round_up() {
        let estimate = kagami_full_allocation_capacity;
        assert_eq!(estimate(1, 0, 0), 0);
        assert_eq!(estimate(0, 1, 0), 1);
        assert_eq!(estimate(8192, 4096, 2), 1);
        assert_eq!(estimate(8193, 4096, 2), 2);
        assert_eq!(estimate(u64::MAX, 2, u64::MAX / 2), 2);
        assert_eq!(estimate(u64::MAX, 1, u64::MAX), 1);
        assert_eq!(estimate(u64::MAX, u64::MAX, 1), 1);
    }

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
