// SPDX-License-Identifier: Apache-2.0
#include "mount/partition_scan.hpp"

#include <fstream>
#include <iostream>
#include <string>

int main(int argc, char** argv) {
    using namespace kagami;
    using namespace kagami::mount;
    if (argc != 4)
        return 2;
    std::ifstream data(argv[3]);
    if (!data)
        return 2;
    module_runtime::Snapshot snapshot;
    std::vector<module_runtime::MountIdentity> mounts;
    std::vector<std::string> names;
    std::string kind;
    while (data >> kind) {
        if (kind == "mount") {
            module_runtime::MountIdentity mount;
            if (!(data >> mount.root >> mount.path >> mount.source))
                return 2;
            mounts.push_back(std::move(mount));
        } else if (kind == "module") {
            std::string id;
            std::string state;
            if (!(data >> id >> state))
                return 2;
            // Summary fields borrow their strings for the duration of the call.
            const std::string_view stable =
                state == "mounted" ? "mounted" : (state == "partial" ? "partial" : "inactive");
            snapshot.modules[std::move(id)].state = stable;
        } else if (kind == "configured") {
            std::string name;
            if (!(data >> name))
                return 2;
            names.push_back(std::move(name));
        } else {
            return 2;
        }
    }
    std::vector<Argument> arguments;
    arguments.reserve(names.size());
    for (const auto& name : names)
        arguments.emplace_back(std::string_view(name));
    PartitionScan result;
    result.discovered.insert("untouched-sentinel");
    result.invalid.insert("untouched-sentinel");
    std::string error;
    if (!discover_module_partitions(argv[1], argv[2], snapshot, mounts,
                                    Arguments(arguments.data(), arguments.size()), result, error)) {
        if (!result.discovered.count("untouched-sentinel") ||
            !result.invalid.count("untouched-sentinel")) {
            return 3;
        }
        std::cerr << error << '\n';
        return 1;
    }
    for (const auto& name : result.discovered)
        std::cout << "discovered " << name << '\n';
    for (const auto& name : result.invalid)
        std::cout << "invalid " << name << '\n';
}
