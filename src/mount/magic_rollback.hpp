#pragma once

#include <iterator>

namespace kagami::mount::magic {

// The journal stores visible targets in attachment order, followed by work.
// Work was mounted first and may still contain partially built skeletons.
template <typename Entries, typename Detach>
bool unwind_magic_mounts(const Entries& entries, Detach&& detach) {
    if (entries.empty())
        return true;
    bool ok = true;
    for (auto it = std::next(entries.rbegin()); it != entries.rend(); ++it)
        ok = detach(*it) && ok;
    return detach(entries.back()) && ok;
}

}  // namespace kagami::mount::magic
