// SPDX-License-Identifier: Apache-2.0
#include "mount/conflict_preview.hpp"
#include "mount/rust_conflict_scan.hpp"

#include <filesystem>
#include <iomanip>
#include <iostream>
#include <string>
#include <vector>

namespace fs = std::filesystem;
namespace mount = kagami::mount;

static void write_quoted(std::string_view text) {
    std::cout << std::quoted(text);
}

static void row(std::string_view file, const std::vector<std::string>& modules) {
    std::cout << "{\"file\":";
    write_quoted(file);
    std::cout << ",\"modules\":[";
    bool first = true;
    for (const auto& module : modules) {
        if (!first)
            std::cout << ',';
        first = false;
        write_quoted(module);
    }
    std::cout << ']';
}

static int legacy(const fs::path& root, const std::vector<std::string>& ids) {
    mount::ConflictOwners owners;
    for (const auto& id : ids) {
        for (const std::string part : {"system", "vendor"}) {
            const auto source = root / id / part;
            const auto kind = fs::symlink_status(source).type();
            if (kind == fs::file_type::not_found)
                continue;
            if (kind != fs::file_type::directory)
                return 1;
            for (const auto& entry : fs::recursive_directory_iterator(source)) {
                const auto type = entry.symlink_status().type();
                if (type != fs::file_type::regular && type != fs::file_type::symlink)
                    continue;
                owners[(fs::path("/") / part / entry.path().lexically_relative(source)).string()]
                    .push_back(id);
            }
        }
    }
    mount::normalize_conflict_owners(owners);
    const auto ancestors = mount::file_ancestor_conflicts(owners);
    std::cout << '[';
    bool first = true;
    for (const auto& [path, ids] : owners) {
        if (ids.size() < 2)
            continue;
        if (!first)
            std::cout << ',';
        first = false;
        row(path, ids);
        std::cout << '}';
    }
    for (const auto& [path, children] : ancestors) {
        if (!first)
            std::cout << ',';
        first = false;
        row(path, owners.at(path));
        std::cout << ",\"descendants\":[";
        bool first_child = true;
        for (const auto& child : children) {
            if (!first_child)
                std::cout << ',';
            first_child = false;
            row(child, owners.at(child));
            std::cout << '}';
        }
        std::cout << "]}";
    }
    std::cout << "]\n";
    return 0;
}

int main(int argc, char** argv) {
    if (argc < 4)
        return 2;
    const std::vector<std::string> ids(argv + 3, argv + argc);
    const fs::path root(argv[2]);
    if (std::string_view(argv[1]) == "legacy")
        return legacy(root, ids);
    std::vector<std::string> paths;
    paths.reserve(ids.size());
    for (const auto& id : ids)
        paths.push_back((root / id).string());
    std::vector<mount::RustConflictRoot> roots;
    for (std::size_t i = 0; i < ids.size(); ++i) {
        roots.push_back({mount::conflict_bytes(ids[i]), mount::conflict_bytes(paths[i])});
    }
    const auto partitions = {mount::conflict_bytes("system"), mount::conflict_bytes("vendor")};
    const std::uint64_t budget = std::string_view(argv[1]) == "timeout" ? 0 : 10'000;
    return mount::kagami_report_file_conflicts(
        roots.data(), roots.size(), partitions.begin(), partitions.size(), budget,
        [](void*, const char* bytes, std::size_t len) {
            std::cout.write(bytes, static_cast<std::streamsize>(len));
        },
        nullptr);
}
