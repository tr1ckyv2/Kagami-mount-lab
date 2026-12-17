// SPDX-License-Identifier: Apache-2.0
#include "mount/boot_status.hpp"

#include <iostream>
#include <string_view>

int main(int argc, char** argv) {
    if (argc != 4)
        return 2;
    if (std::string_view(argv[1]) == "stage") {
        const auto result = kagami::mount::diagnostics::read_mount_stage_selected(argv[2], argv[3]);
        std::cout << result.result << '|' << result.phase << '\n';
    } else {
        const auto result =
            kagami::mount::diagnostics::read_ordinary_backend_selected(argv[2], argv[3]);
        if (result)
            std::cout << result->state << '|' << result->symlinks_created << '|'
                      << result->cleanup_incomplete << '\n';
        else
            std::cout << "null\n";
    }
}
