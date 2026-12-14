#include "mount/magic_rollback.hpp"

#include <cassert>
#include <string_view>
#include <vector>

int main() {
    using kagami::mount::magic::unwind_magic_mounts;
    using Paths = std::vector<std::string_view>;
    Paths calls;
    const auto accept = [&](std::string_view path) {
        calls.push_back(path);
        return true;
    };
    assert(unwind_magic_mounts(Paths{}, accept) && calls.empty());
    assert(unwind_magic_mounts(Paths{"/work"}, accept) && calls == Paths{"/work"});
    calls.clear();
    const Paths journal{"/nested/first", "/also", "/last", "/work"};
    const Paths expected{"/last", "/also", "/nested/first", "/work"};
    assert(unwind_magic_mounts(journal, accept) && calls == expected);
    calls.clear();
    assert(!unwind_magic_mounts(journal, [&](std::string_view path) {
        (void)accept(path);
        return path != "/last";
    }));
    assert(calls == expected);
    calls.clear();
    assert(!unwind_magic_mounts(journal, [&](std::string_view path) {
        (void)accept(path);
        // Simulate a busy second target. Other owned cleanup remains attempted.
        return path != "/also";
    }));
    assert(calls == expected);
}
