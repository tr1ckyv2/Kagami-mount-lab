// SPDX-License-Identifier: Apache-2.0
#include "mount/boot_timing.hpp"

#include <cassert>
#include <cstdlib>
#include <optional>
#include <string>
#include <tuple>

int main() {
    namespace fs = std::filesystem;
    namespace diagnostics = kagami::mount::diagnostics;
    auto pattern = (fs::temp_directory_path() / "kagami-boot-timing-XXXXXX").string();
    assert(mkdtemp(pattern.data()) != nullptr);
    const fs::path root(pattern);
    const auto write = [&](const char* file, const std::optional<std::string>& text) {
        if (text) {
            std::ofstream output(root / file, std::ios::binary);
            assert(output << *text);
        } else {
            fs::remove(root / file);
        }
    };
    const auto pair = [](const diagnostics::BootTiming& timing) {
        return std::make_tuple(timing.phases_valid, timing.scan_valid, timing.apks, timing.hosts,
                               timing.mount, timing.scan);
    };
    const std::optional<std::string> phases[] = {
        std::nullopt,
        "",
        "current 0 15 250",
        "current\v000000\t000015 600000\n",
        "prior 0 15 250",
        "current 0 15 600001",
        "current 0 15 0000000",
        "current +0 15 250",
        "current -1 15 250",
        "current 0 15 250 extra",
        "current 0 15",
        " current 3 4 5 \r\n",
        std::string("current 1 2 3") + '\0',
        "current 1 2 3 " + std::string(8192, ' '),
    };
    const std::optional<std::string> scans[] = {
        std::nullopt, "current 0", "current 15", "prior 15", "current 600001", "current 15 extra",
    };
    for (const auto& phase : phases) {
        write("mount-times", phase);
        for (const auto& scan : scans) {
            write("module-scan-time", scan);
            for (const auto* boot : {"current", "prior", ""}) {
                assert(pair(diagnostics::read_boot_timing_native(root, boot)) ==
                       pair(diagnostics::read_boot_timing(root, boot)));
            }
        }
    }
    fs::remove_all(root);
}
