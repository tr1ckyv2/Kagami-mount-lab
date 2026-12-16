// SPDX-License-Identifier: Apache-2.0
#include "mount/cleanup_preview.hpp"

#include <cassert>
#include <string>
#include <tuple>
#include <vector>

namespace diagnostic = kagami::mount::diagnostics;

int main() {
    using Sample = std::tuple<std::string, std::uint64_t, std::uint64_t, std::uint64_t>;
    const std::string header = "KAGAMI_MOUNTS_V2 current\n";
    std::vector<std::string> cases = {
        "", header, "KAGAMI_MOUNTS_V2 prior\n1 2 3 \"/sample\"\n",
        header + "1 2 3 \"/sample\"",
        header + "1 2 3 \"/sample\"\n2 0 3 \"/another\"\n",
        header + "1 2 3 \"/sample\"\n2 3 4 \"/sam\\ple\"\n",
        header + std::string("1 2 3 \"/\xff\"\n"),
        header + std::string("1 2 3 \"/a") + '\0' + "b\"\n",
    };
    for (const auto* number : {"1", "+1", "01", "0", "-1", "18446744073709551615",
                               "18446744073709551616", "1x"}) {
        for (const auto* path : {"/valid", "/a b", "/quoted\\\"name", "/a\\\\b", "/../a",
                                 "/x/..", "/./", "/x/", "/a//b", "not-absolute"}) {
            for (const auto* separator : {" ", "\t", "\v"}) {
                cases.push_back(header + number + separator + "2 3 \"" + path + "\"\r\n");
            }
        }
    }
    auto many = header;
    for (int row = 0; row < 512; ++row) {
        many += "1 0 3 \"/row" + std::to_string(row) + "\"\n";
    }
    cases.push_back(many);
    cases.push_back(many + "1 0 3 \"/extra\"\n");
    auto exact_size = header + "1 0 3 \"/";
    exact_size.append(diagnostic::max_cleanup_journal_bytes - exact_size.size() - 2, 'a');
    exact_size += "\"\n";
    cases.push_back(exact_size);
    cases.push_back(exact_size + "\n");

    for (const auto& input : cases) {
        std::vector<Sample> before;
        std::vector<Sample> after;
        const auto capture = [](auto& log) {
            return [&log](const std::string& path, std::uint64_t id, std::uint64_t dev,
                          std::uint64_t inode) {
                log.emplace_back(path, id, dev, inode);
                return path.size() % 2 == 0;
            };
        };
        const auto native = diagnostic::preview_cleanup(input, "current", capture(before));
        const auto selected =
            diagnostic::preview_cleanup_selected(input, "current", capture(after));
        assert(native.status == selected.status && native.retained == selected.retained &&
               native.unmatched == selected.unmatched && before == after);
    }
}
