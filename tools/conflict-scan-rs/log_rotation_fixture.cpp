// SPDX-License-Identifier: Apache-2.0
#include "core/log.hpp"

#include <cstdlib>
#include <iostream>
#include <string>

int main(int argc, char** argv) {
    if (argc != 3)
        return 2;
    if (setenv("KAGAMI_DATA_DIR", argv[1], 1) != 0)
        return 2;
    std::string error;
    if (!kagami::logging::prepare_boot_log(error, argv[2])) {
        std::cerr << "rotation failed\n";
        return 1;
    }
    return 0;
}
