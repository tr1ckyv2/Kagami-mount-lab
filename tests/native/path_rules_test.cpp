#include "core/path_rules.hpp"

#include <cassert>
#include <string>

using namespace kagami::core;

int main() {
    std::string out;
    std::string error;

    assert(normalize_rule_path("/system//etc/./hosts/", 4095, out, error));
    assert(out == "/system/etc/hosts");
    assert(normalize_rule_path("/data/adb/magisk", 4095, out, error));
    assert(out == "/data/adb/magisk");
    assert(normalize_rule_path("///system/", 4095, out, error));
    assert(out == "/system");

    assert(!normalize_rule_path("", 4095, out, error));
    assert(!normalize_rule_path("relative/path", 4095, out, error));
    assert(!normalize_rule_path("/", 4095, out, error));
    assert(!normalize_rule_path("/.", 4095, out, error));
    assert(!normalize_rule_path("/system/../etc", 4095, out, error));
    assert(!normalize_rule_path("/system/..", 4095, out, error));
    assert(!normalize_rule_path("/system/bad\npath", 4095, out, error));
    assert(!normalize_rule_path("/" + std::string(255, 'a'), 255, out, error));
    assert(error.find("255") != std::string::npos);
}
