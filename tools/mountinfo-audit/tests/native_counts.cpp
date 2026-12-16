// SPDX-License-Identifier: MIT
// Host-only count adapter for the existing ordinary C++ display parser.
#include "core/mount_table.hpp"

#include <iostream>

int main() {
    kagami::mount_table::Table table;
    int error = 0;
    // The comparison runner supplies an already captured regular file on stdin.
    if (!table.prepare_file("/dev/stdin", error))
        return 2;
    std::size_t overlay = 0, tmpfs = 0, other = 0;
    table.consume([&](const auto& entry) {
        if (entry.fstype == "overlay")
            ++overlay;
        else if (entry.fstype == "tmpfs")
            ++tmpfs;
        else
            ++other;
        return true;
    });
    std::cout << "{\"mounts\":" << overlay + tmpfs + other << ",\"overlay\":" << overlay
              << ",\"tmpfs\":" << tmpfs << ",\"other\":" << other << "}\n";
}
