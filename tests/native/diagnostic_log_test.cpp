#include "core/log.hpp"

#include <unistd.h>
#include <cassert>
#include <cerrno>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>

int main() {
    namespace fs = std::filesystem;
    namespace logging = kagami::logging;
    auto pattern = (fs::temp_directory_path() / "kagami-diagnostic-log-XXXXXX").string();
    assert(mkdtemp(pattern.data()) != nullptr);
    assert(setenv("KAGAMI_DATA_DIR", pattern.c_str(), 1) == 0);
    const fs::path directory(pattern);
    const auto log = directory / "daemon.log";
    const auto marker = directory / "diagnostic-logging.enabled";
    const auto contents = [&] {
        std::ifstream input(log);
        return std::string(std::istreambuf_iterator<char>(input), {});
    };
    std::string error;
    errno = EBUSY;
    assert(!logging::enabled(logging::Level::Error));
    assert(logging::prepare_boot_log(error) && error.empty());
    logging::write(logging::Level::Error, "fixture", "disabled");
    assert(errno == EBUSY);
    assert(!fs::exists(log));
    assert(!fs::exists(directory / "daemon.log.boot"));
    assert(!fs::exists(directory / "daemon.log.lock"));

    // A symlink or directory is not a valid opt-in marker.
    fs::create_directory(marker);
    assert(!logging::enabled(logging::Level::Info));
    fs::remove(marker);
    const auto other = directory / "other";
    std::ofstream(other).put('x');
    fs::create_symlink(other, marker);
    assert(!logging::enabled(logging::Level::Info));
    fs::remove(marker);

    std::ofstream(marker).close();
    assert(logging::enabled(logging::Level::Info));
    assert(!logging::enabled(logging::Level::Debug));
    logging::write(logging::Level::Info, "fixture", "enabled");
    logging::write(logging::Level::Debug, "fixture", "debug disabled");
    logging::set_debug_enabled(true);
    logging::write(logging::Level::Debug, "fixture", "debug active");
    const auto enabled = contents();
    assert(enabled.find("[INFO] [fixture] enabled") != std::string::npos);
    assert(enabled.find("debug disabled") == std::string::npos);
    assert(enabled.find("[DEBUG] [fixture] debug active") != std::string::npos);

    fs::remove(marker);
    assert(!logging::enabled(logging::Level::Debug));
    assert(logging::prepare_boot_log(error, "future-boot") && error.empty());
    logging::write(logging::Level::Error, "fixture", "disabled again");
    assert(contents() == enabled);
    assert(!fs::exists(directory / "daemon.log.old"));

    std::ofstream(marker).close();
    logging::write(logging::Level::Warning, "fixture", "enabled again");
    assert(contents().find("[WARN] [fixture] enabled again") != std::string::npos);
    fs::remove_all(directory);
}
