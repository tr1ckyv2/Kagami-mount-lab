#include "mount/diagnostics.hpp"

#include <cassert>
#include <sstream>

int main() {
    namespace diagnostics = kagami::mount::diagnostics;
    diagnostics::LiveCounts counts;
    counts.observe("/proc/self/status", "bind");
    counts.observe("/proc/self", "proc");   // symlink, not a mounted directory target
    counts.observe("/proc/self/task", "tmpfs");
    counts.observe("/proc", "overlay");
    counts.observe("/proc/self/kagami-diagnostic-nonexistent", "bind");
    assert(counts.total == 5 && counts.files == 1 && counts.directories == 2);
    assert(counts.unclassified == 2 && counts.overlay == 1 && counts.tmpfs == 1);
    std::istringstream ok("current ok 9\n");
    const auto result = diagnostics::read_result(ok, "current");
    assert(result && result->state == "ok" && result->symlinks_created == 9);
    std::istringstream failed("current failed 0");
    const auto failure = diagnostics::read_result(failed, "current");
    assert(failure && failure->state == "failed");
    std::istringstream skipped("current skipped 0");
    const auto skip = diagnostics::read_result(skipped, "current");
    assert(skip && skip->state == "skipped");
    for (const auto* text : {"", "prior failed 0", "current partial 0", "current ok -1",
                             "current ok 2bad", "current ok 2 trailing", "current ok"}) {
        std::istringstream invalid(text);
        assert(!diagnostics::read_result(invalid, "current"));
    }
}
