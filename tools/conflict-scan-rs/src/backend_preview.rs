// SPDX-License-Identifier: Apache-2.0
//! Decision table for the read-only ordinary backend preview.
const NONE: u32 = 0;
const OVERLAY: u32 = 1;
const MAGIC: u32 = 2;
const NATIVE: u32 = 3;
const UNKNOWN: u32 = 4;
const AUTO_DRAFT: u32 = 3;

#[repr(C)]
#[derive(Debug, Eq, PartialEq)]
pub struct Preview {
    backend: u32,
    reason: u32,
}

fn explain(selected: u32, fallback: u32, draft: u32, global_override: bool, flags: u32) -> Preview {
    let has_prop = flags & 1 != 0;
    let inactive = flags & 2 != 0;
    let backend_content = flags & 4 != 0;
    let native_payload = flags & 8 != 0;
    let needs_magic = flags & 16 != 0;
    let inspect_root_files = flags & 32 != 0;
    let native_allowed = flags & 64 != 0;
    if !has_prop {
        return Preview {
            backend: UNKNOWN,
            reason: 0,
        };
    }
    if inactive {
        return Preview {
            backend: NONE,
            reason: 1,
        };
    }

    let direct = inspect_root_files && needs_magic;
    let backend = if !backend_content {
        if native_payload && native_allowed {
            NATIVE
        } else {
            NONE
        }
    } else if direct {
        fallback
    } else {
        selected
    };
    let reason = if global_override {
        2
    } else if draft == NONE {
        3
    } else if !backend_content {
        4
    } else if direct {
        5
    } else if draft == AUTO_DRAFT {
        6
    } else if backend == draft {
        7
    } else {
        8
    };
    Preview { backend, reason }
}

/// The native preview adapter passes only the existing ordinary choices.
#[no_mangle]
pub extern "C" fn kagami_explain_ordinary_backend(
    selected: u32,
    fallback: u32,
    draft: u32,
    global_override: u32,
    flags: u32,
) -> Preview {
    if !matches!(selected, NONE | OVERLAY | MAGIC)
        || !matches!(fallback, NONE | OVERLAY | MAGIC)
        || !matches!(draft, NONE | OVERLAY | MAGIC | AUTO_DRAFT)
        || global_override > 1
        || flags > 127
    {
        return Preview {
            backend: UNKNOWN,
            reason: 0,
        };
    }
    explain(selected, fallback, draft, global_override != 0, flags)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_reasons_keep_their_priority() {
        assert_eq!(
            explain(OVERLAY, MAGIC, NONE, true, 0),
            Preview {
                backend: UNKNOWN,
                reason: 0
            }
        );
        assert_eq!(
            explain(OVERLAY, MAGIC, NONE, true, 3),
            Preview {
                backend: NONE,
                reason: 1
            }
        );
        assert_eq!(
            explain(OVERLAY, MAGIC, NONE, true, 1 | 4 | 16 | 32),
            Preview {
                backend: MAGIC,
                reason: 2
            }
        );
        assert_eq!(
            explain(OVERLAY, MAGIC, AUTO_DRAFT, false, 1 | 8 | 64),
            Preview {
                backend: NATIVE,
                reason: 4
            }
        );
    }
}
