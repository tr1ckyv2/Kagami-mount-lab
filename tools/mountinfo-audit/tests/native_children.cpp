// SPDX-License-Identifier: MIT
#include "mount/overlay_mountinfo.hpp"

#include <iostream>

int main(int argc, char** argv) {
    if (argc != 2)
        return 2;
    std::vector<std::string> paths;
    if (!kagami::mount::overlay::collect_child_mounts(std::cin, argv[1], paths))
        return 2;
    for (const auto& path : paths) {
        std::cout << path.size() << '\n';
        std::cout.write(path.data(), static_cast<std::streamsize>(path.size()));
    }
    return std::cout ? 0 : 2;
}
