// Host-only parity runner. Link the original scanner, not a copied parser.
#include "mount/module_scan.hpp"

#include <iostream>
#include <string_view>

namespace {
void field(std::string_view value) {
    std::cout << value.size() << '\n';
    if (!value.empty())
        std::cout.write(value.data(), static_cast<std::streamsize>(value.size()));
}
}  // namespace

int main(int argc, char** argv) {
    if (argc != 2)
        return 2;
    kagami::Config config;
    kagami::mount::ModuleScanner scanner;
    kagami::mount::ModuleFacts facts;
    kagami::mount::ModuleProperties props;
    int error = 0;
    if (!scanner.prepare_scan(config))
        return 3;
    if (!scanner.observe(argv[1], facts, props, error, false) || error)
        return error == EOVERFLOW ? 2 : 3;
    if (props.has_name)
        field(props.name);
    else
        std::cout << "-\n";
    field(props.version);
    field(props.author);
    field(props.description);
    return std::cout ? 0 : 3;
}
