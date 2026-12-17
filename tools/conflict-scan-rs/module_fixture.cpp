// SPDX-License-Identifier: Apache-2.0
#include "mount/module_inventory.hpp"
#include "mount/module_scan.hpp"

#include <iomanip>
#include <iostream>
#include <string_view>

int main(int argc, char** argv) {
    using namespace kagami;
    if (argc == 4 && std::string_view(argv[1]) == "index") {
        mount::ModuleInventory index;
        int error = 0;
        const auto* staged = std::string_view(argv[3]) == "-" ? nullptr : argv[3];
        if (!index.read_inventory(argv[2], staged, 2, error)) {
            std::cerr << error << '\n';
            return 1;
        }
        if (!index.append_runtime("observed") || !index.append_runtime("both"))
            return 2;
        index.sort();
        for (const auto& item : index) {
            std::cout << (item.staged ? '1' : '0') << item.id.c_str() << '\n';
        }
        return 0;
    }
    if (argc == 3 && std::string_view(argv[1]) == "props") {
        const Config config{};
        mount::ModuleScanner scanner;
        mount::ModuleFacts facts;
        mount::ModuleProperties props;
        int error = 0;
        if (!scanner.prepare_scan(config) ||
            !scanner.observe(argv[2], facts, props, error, false, false) ||
            !scanner.observed_properties(props, error)) {
            std::cerr << error << '\n';
            return 1;
        }
        std::cout << props.has_name << '|';
        for (const auto text : {props.name, props.version, props.author, props.description}) {
            std::cout << text.size() << ':';
            if (!text.empty()) {
                std::cout.write(text.data(), static_cast<std::streamsize>(text.size()));
            }
        }
        return 0;
    }
    return 2;
}
