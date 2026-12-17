// SPDX-License-Identifier: Apache-2.0
#include "mount/diagnostics.hpp"

#include <filesystem>
#include <fstream>
#include <iostream>

int main(int argc, char** argv) {
    if (argc != 2)
        return 2;
    namespace fs = std::filesystem;
    const fs::path root = argv[1];
    fs::create_directory(root / "dir");
    std::ofstream(root / "plain") << "synthetic";
    fs::create_symlink(root / "plain", root / "link");
    std::ofstream(root / "bytes-\xff") << "opaque path";
    const auto plain = (root / "plain").native();
    const auto embedded = plain + std::string("\0suffix", 7);
    const auto nul = std::string("\0", 1);
    const std::string oversized(PATH_MAX, 'x');
    const std::string targets[] = {plain,
                                   (root / "dir").native(),
                                   (root / "link").native(),
                                   (root / "missing").native(),
                                   (root / "bytes-\xff").native(),
                                   embedded,
                                   nul,
                                   "",
                                   oversized};
    const std::string types[] = {"ext4", "overlay", "tmpfs", "Overlay", "overlay-extra", ""};
    for (const auto& target : targets) {
        for (const auto& type : types) {
            kagami::mount::diagnostics::LiveCounts c;
            c.observe(target, type);
            c.observe(plain, "tmpfs");
            std::cout << c.total << ' ' << c.files << ' ' << c.directories << ' ' << c.unclassified
                      << ' ' << c.overlay << ' ' << c.tmpfs << '\n';
        }
    }
}
