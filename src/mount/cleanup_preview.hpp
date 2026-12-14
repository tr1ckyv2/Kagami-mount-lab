#pragma once

#include <charconv>
#include <cstdint>
#include <iomanip>
#include <set>
#include <sstream>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace kagami::mount::diagnostics {

inline constexpr std::size_t max_cleanup_journal_bytes = 64 * 1024;

struct CleanupPreview {
    std::string_view status = "unverified";
    std::size_t retained = 0;
    std::size_t unmatched = 0;
};

// The caller samples identity without modifying any mount. A matching journal
// entry is only a candidate: an attachment may not have reached the journal,
// and a foreign overmount may race any separate path-based detach.
template <typename Matches>
CleanupPreview preview_cleanup(std::string_view content, std::string_view boot,
                               const Matches& matches) {
    if (boot.empty() || content.empty() || content.size() > max_cleanup_journal_bytes ||
        content.back() != '\n') {
        return {};
    }
    std::istringstream input{std::string(content)};
    std::string line;
    if (!std::getline(input, line) ||
        line != std::string("KAGAMI_MOUNTS_V2 ") + std::string(boot)) {
        return {};
    }
    struct Row {
        std::string target;
        std::uint64_t id, device, inode;
    };
    std::set<std::string> paths;
    std::vector<Row> rows;
    while (std::getline(input, line)) {
        Row entry{};
        std::string ids[3];
        std::istringstream row(line);
        if (!(row >> ids[0] >> ids[1] >> ids[2] >> std::ws) || row.peek() != '"' ||
            !(row >> std::quoted(entry.target)) || !(row >> std::ws).eof() ||
            entry.target.size() < 2 || entry.target.front() != '/' || entry.target.back() == '/' ||
            entry.target.find("//") != std::string::npos ||
            entry.target.find("/./") != std::string::npos ||
            entry.target.find("/../") != std::string::npos ||
            entry.target.compare(entry.target.size() - 2, 2, "/.") == 0 ||
            (entry.target.size() >= 3 &&
             entry.target.compare(entry.target.size() - 3, 3, "/..") == 0) ||
            entry.target.find_first_of("\r\n") != std::string::npos ||
            entry.target.find('\0') != std::string::npos || !paths.insert(entry.target).second ||
            rows.size() >= 512) {
            return {};
        }
        const auto number = [](const std::string& text, std::uint64_t& value) {
            const auto* end = text.data() + text.size();
            const auto parsed = std::from_chars(text.data(), end, value);
            return parsed.ec == std::errc{} && parsed.ptr == end;
        };
        if (!number(ids[0], entry.id) || !entry.id || !number(ids[1], entry.device) ||
            !number(ids[2], entry.inode) || !entry.inode) {
            return {};
        }
        rows.push_back(std::move(entry));
    }
    if (rows.empty()) {
        return {};
    }
    CleanupPreview result{"journal_sampled"};
    for (auto it = rows.rbegin(); it != rows.rend(); ++it) {
        if (matches(it->target, it->id, it->device, it->inode)) {
            ++result.retained;
        } else {
            ++result.unmatched;
        }
    }
    return result;
}

}  // namespace kagami::mount::diagnostics
