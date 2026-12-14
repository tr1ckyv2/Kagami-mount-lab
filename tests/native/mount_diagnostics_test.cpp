#include "mount/diagnostics.hpp"
#include "mount/cleanup_preview.hpp"

#include <cassert>
#include <sstream>

int main() {
    namespace diagnostics = kagami::mount::diagnostics;
    std::vector<std::string> samples;
    const auto probe = [&](const std::string& path, uint64_t id, uint64_t device, uint64_t inode) {
        samples.push_back(path);
        // The second attachment's identity changed; its old path is not proof.
        return path == "/system/a" && id == 10 && device == 2 && inode == 20;
    };
    const auto sample = diagnostics::preview_cleanup(
        "KAGAMI_MOUNTS_V2 current\n10 2 20 \"/system/a\"\n11 2 21 \"/system/b\"\n",
        "current", probe);
    assert(sample.status == "journal_sampled" && sample.retained == 1 && sample.unmatched == 1);
    assert((samples == std::vector<std::string>{"/system/b", "/system/a"}));
    samples.clear();
    for (const auto* invalid : {"", "KAGAMI_MOUNTS_V2 prior\n10 2 20 \"/system/a\"\n",
                                "KAGAMI_MOUNTS_V2 current\n10 2 20 \"/system/a\"\nbad\n",
                                "KAGAMI_MOUNTS_V2 current\n10 2 20 \"/system/../foreign\"\n",
                                "KAGAMI_MOUNTS_V2 current\n10 2 20 \"/system/a\"",
                                "/system/a\n"}) {
        assert(diagnostics::preview_cleanup(invalid, "current", probe).status == "unverified");
    }
    assert(samples.empty());
    diagnostics::LiveCounts counts;
    counts.observe("/proc/self/status", "bind");
    counts.observe("/proc/self", "proc");  // symlink, not a mounted directory target
    counts.observe("/proc/self/task", "tmpfs");
    counts.observe("/proc", "overlay");
    counts.observe("/proc/self/kagami-diagnostic-nonexistent", "bind");
    assert(counts.total == 5 && counts.files == 1 && counts.directories == 2);
    assert(counts.unclassified == 2 && counts.overlay == 1 && counts.tmpfs == 1);
    std::istringstream preparing("current running prepare-hosts");
    auto phase = diagnostics::read_mount_stage(preparing, "current");
    assert(phase.result == "running" && phase.phase == "prepare-hosts");
    std::istringstream missing("current 127 controller-missing");
    phase = diagnostics::read_mount_stage(missing, "current");
    assert(phase.result == "127" && phase.phase == "controller-missing");
    std::istringstream legacy("current 0");
    phase = diagnostics::read_mount_stage(legacy, "current");
    assert(phase.result == "0" && phase.phase.empty());
    for (const auto* value : {"prior running prepare-hosts", "current 256 mount-finished",
                              "current 00 mount-finished", "current not-a-code"}) {
        std::istringstream input(value);
        assert(diagnostics::read_mount_stage(input, "current").result.empty());
    }
    for (const auto* value : {"current running user-input", "current running mount-all extra",
                              "current running mount-finished"}) {
        std::istringstream input(value);
        phase = diagnostics::read_mount_stage(input, "current");
        assert(phase.result == "running" && phase.phase.empty());
    }
    std::istringstream timing("current 0 15 250");
    const auto times = diagnostics::read_timing<3>(timing, "current");
    assert(times && (*times)[0] == 0 && (*times)[1] == 15 && (*times)[2] == 250);
    for (const auto* value : {"prior 0 15 250", "current 0 15 600001", "current -1 0 15",
                              "current 0 15", "current 0 15 250 extra"}) {
        std::istringstream bad(value);
        assert(!diagnostics::read_timing<3>(bad, "current"));
    }
    std::istringstream ok("current ok 9\n");
    const auto result = diagnostics::read_result(ok, "current");
    assert(result && result->state == "ok" && result->symlinks_created == 9);
    std::istringstream failed("current failed 0");
    const auto failure = diagnostics::read_result(failed, "current");
    assert(failure && failure->state == "failed" && !failure->cleanup_incomplete);
    std::istringstream incomplete("current failed 0 cleanup_incomplete");
    const auto dirty = diagnostics::read_result(incomplete, "current");
    assert(dirty && dirty->state == "failed" && dirty->cleanup_incomplete);
    for (const auto* text : {"prior failed 0 cleanup_incomplete", "current ok 0 cleanup_incomplete",
                            "current failed 0 cleanup_incomplete extra"}) {
        std::istringstream invalid(text);
        assert(!diagnostics::read_result(invalid, "current"));
    }
    std::istringstream skipped("current skipped 0");
    const auto skip = diagnostics::read_result(skipped, "current");
    assert(skip && skip->state == "skipped");
    for (const auto* text : {"", "prior failed 0", "current partial 0", "current ok -1",
                             "current ok 2bad", "current ok 2 trailing", "current ok"}) {
        std::istringstream invalid(text);
        assert(!diagnostics::read_result(invalid, "current"));
    }
}
