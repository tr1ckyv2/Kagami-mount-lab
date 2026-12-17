#include "core/command.hpp"
#include <iterator>

#include <charconv>
#include <chrono>
#include "core/daemon.hpp"
#include "core/human_bytes.hpp"
#include "core/json.hpp"
#include "core/json_value.hpp"
#include "core/lkm.hpp"
#include "core/log.hpp"
#include "core/mount_table.hpp"
#include "core/path_rules.hpp"
#include "core/prepared_input.hpp"
#include "core/runtime.hpp"
#include "core/storage_summary.hpp"
#include "core/update_preview.hpp"
#include "kagami/config.hpp"
#include "kagami/kasumi_client.hpp"
#include "kagami/kasumi_uapi.h"
#include "mount/backend.hpp"
#include "mount/backend_preview.hpp"
#include "mount/boot_status.hpp"
#include "mount/boot_timing.hpp"
#include "mount/cleanup_preview.hpp"
#include "mount/conflict_preview.hpp"
#if defined(KAGAMI_RUST_CONFLICT_SCAN)
#include "mount/rust_conflict_scan.hpp"
#endif
#include "mount/diagnostics.hpp"
#include "mount/kasumi.hpp"
#include "mount/kasumi_evasion.hpp"
#include "mount/magic_mount.hpp"
#include "mount/module_inventory.hpp"
#include "mount/module_runtime.hpp"
#include "mount/mount_fs.hpp"
#include "mount/overlayfs.hpp"
#include "mount/partition_scan.hpp"
#include "mount/storage.hpp"
#include "mount/workspace_fixture.hpp"

#include <algorithm>
#include <cctype>
#include <cerrno>
#include <climits>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <map>
#include <set>
#include <sstream>
#include <string>
#include <vector>
#include "core/number.hpp"
#include "core/output.hpp"

#if defined(__ANDROID__)
#include <sys/system_properties.h>
#endif

namespace kagami {

namespace fs = std::filesystem;

namespace {
inline constexpr std::array<const char*, 6> partition_paths = {"/system",     "/vendor", "/product",
                                                               "/system_ext", "/odm",    "/oem"};
inline constexpr std::array<std::string_view, 6> partition_names = {
    "system", "vendor", "product", "system_ext", "odm", "oem"};
const auto& builtin_partitions() noexcept {
    return partition_names;
}
}  // namespace

namespace {
fs::path data_dir() {
    return runtime_data_dir();
}

fs::path modules_dir() {
    return runtime_modules_dir();
}

fs::path module_update_root(const fs::path& root) {
    // KernelSU promotes staged modules into its own module directory.
    const auto managed = modules_dir();
    std::error_code ec;
    if ((root / ".").lexically_normal() != (managed / ".").lexically_normal() &&
        !fs::equivalent(root, managed, ec))
        return {};
    return (managed / ".." / "modules_update").lexically_normal();
}

bool has_staged_module(const fs::path& update_root, std::string_view id, int& error) {
    if (update_root.empty())
        return false;
    char bytes[PATH_MAX];
    bounded::Writer path(bytes, sizeof(bytes));
    if (!path.write(update_root.native(), '/', id, "/module.prop", '\0')) {
        error = ENAMETOOLONG;
        return false;
    }
    struct stat prop{};
    if (stat(bytes, &prop) == 0)
        return S_ISREG(prop.st_mode);
    if (errno != ENOENT && errno != ENOTDIR)
        error = errno;
    return false;
}

fs::path config_file() {
    return runtime_config_file();
}

fs::path user_hide_rules_file() {
    return data_dir() / "user_hide_rules.json";
}

void print_usage(output::Context& destination) {
    output::out(
        destination, "Kagami ", KAGAMI_VERSION, "\n", "usage:\n", "  kagamid version\n",
        "  kagamid config show\n", "  kagamid config gen [-o PATH]\n",
        "  kagamid config checkpoint|checkpoint-diff\n",
        "  kagamid config restore-checkpoint REVISION\n", "  kagamid config merge-json JSON\n",
        "  kagamid config apply [PATH]\n",
        "  kagamid config policy set <owner> <allow-csv|-> <deny-csv|-> <isolated:on|off>\n",
        "  kagamid daemon status|serve|call|ping|stop\n",
        "  kagamid api "
        "system|storage|lkm|kasumi|features|feature-diagnostics|hooks|policy|policy-check|backends|"
        "meta|"
        "workspace-fixture\n",
        "  kagamid module "
        "list|add|delete|set-mode|set-bypass|add-rule|remove-rule|apply|hot-mount|hot-unmount|"
        "check-conflicts|"
        "mount-all|unmount|normalize\n",
        "  kagamid module preview-backends <id>\n", "  kagamid module mount-all [--late-load]\n",
        "  kagamid recovery status|boot-completed|reset\n",
        "  kagamid kasumi "
        "version|list|enable|disable|clear|fix-mounts|hide-overlay-xattrs|mount-hide "
        "off|on|normal|maps|policy|conflicts|ack-conflicts\n",
        "  kagamid lkm load|unload|status|autoload|set-autoload|set-kmi|clear-kmi\n",
        "  kagamid evasion apply <profile.json>|show|clear\n",
        "  kagamid evasion camo add <uid> <orig_comm> <masked_comm>|del <uid> <orig_comm>\n",
        "  kagamid evasion property add <name> <value> [0|2]|del <name>|preset general\n",
        "  kagamid evasion whiteout add <path>|del <path>\n",
        "  kagamid hide list [--details]|add <path> [--bypass]|remove <path>|suggest\n");
}

std::string arg_or_default(Arguments args, std::size_t index, const std::string& fallback) {
    return index < args.size() ? std::string(std::string_view(args[index])) : fallback;
}

bool system_boot_completed() {
#if defined(__ANDROID__)
    char value[PROP_VALUE_MAX] = {};
    if (__system_property_get("sys.boot_completed", value) > 0) {
        return std::string(value) == "1";
    }
#endif
    return false;
}

void print_string_array(output::Context& destination, const std::vector<std::string>& values) {
    output::out(destination, "[");
    for (std::size_t i = 0; i < values.size(); ++i) {
        if (i > 0) {
            output::out(destination, ",");
        }
        output::out(destination, bounded::quoted(values[i]));
    }
    output::out(destination, "]");
}

void print_u32_array(output::Context& destination, const std::vector<std::uint32_t>& values) {
    output::out(destination, "[");
    for (std::size_t i = 0; i < values.size(); ++i) {
        if (i > 0) {
            output::out(destination, ",");
        }
        output::out(destination, values[i]);
    }
    output::out(destination, "]");
}

std::string read_file(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) {
        return "";
    }
    std::ostringstream out;
    std::copy(std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>(),
              std::ostreambuf_iterator<char>(out));
    return out.str();
}

bool write_file(const fs::path& path, const std::string& content) {
    std::error_code ec;
    fs::create_directories(path.parent_path(), ec);
    if (ec)
        return false;
    std::ofstream out(path, std::ios::binary | std::ios::trunc);
    if (!out) {
        return false;
    }
    out << content;
    return out.good();
}

bool valid_module_id(const std::string& id) {
    return !id.empty() && std::all_of(id.begin(), id.end(), [](unsigned char c) {
        return std::isalnum(c) || c == '_' || c == '-' || c == '.';
    });
}

bool valid_module_mode(const std::string& mode) {
    return mode == "auto" || mode == "kasumi" || mode == "overlay" || mode == "magic" ||
           mode == "none" || mode == "hide";
}

bool parse_unsigned_long(const std::string& value, unsigned long& out) {
    return parse_unsigned(value, out);
}

bool parse_evasion_uid(const std::string& value, std::int32_t& out) {
    if (value == "-1") {
        out = -1;
        return true;
    }
    if (value.empty() || value.find_first_not_of("0123456789") != std::string::npos)
        return false;
    unsigned long parsed = 0;
    if (!parse_unsigned(value, parsed) || parsed > 2147483647UL)
        return false;
    out = static_cast<std::int32_t>(parsed);
    return true;
}

std::vector<std::string> parse_json_string_array(const std::string& json) {
    std::vector<std::string> values;
    bool in_string = false;
    bool escape = false;
    std::string value;

    for (char const c : json) {
        if (!in_string) {
            if (c == '"') {
                in_string = true;
                value.clear();
            }
            continue;
        }
        if (escape) {
            value.push_back(c);
            escape = false;
            continue;
        }
        if (c == '\\') {
            escape = true;
            continue;
        }
        if (c == '"') {
            values.push_back(value);
            in_string = false;
            continue;
        }
        value.push_back(c);
    }
    return values;
}

std::vector<std::string> load_user_hide_rules() {
    return parse_json_string_array(read_file(user_hide_rules_file()));
}

bool save_user_hide_rules(const std::vector<std::string>& rules) {
    std::ostringstream out;
    out << "[\n";
    for (std::size_t i = 0; i < rules.size(); ++i) {
        out << "  " << json_quote(rules[i]);
        if (i + 1 < rules.size()) {
            out << ",";
        }
        out << "\n";
    }
    out << "]\n";
    return write_file(user_hide_rules_file(), out.str());
}

std::string_view kernel_release(std::string_view version) noexcept {
    version = mount_table::next_line(version);
    constexpr std::string_view marker = "Linux version ";
    const auto start = version.find(marker);
    if (start == std::string_view::npos)
        return version.empty() ? "Unknown" : version;
    version.remove_prefix(start + marker.size());
    version.remove_suffix(version.size() - std::min(version.find(' '), version.size()));
    return version;
}

const char* selinux_status() noexcept {
    const posix::Fd fd(open("/sys/fs/selinux/enforce", O_RDONLY | O_CLOEXEC));
    if (fd.get() < 0)
        return "Unknown";
    char bytes[2];
    std::size_t size = 0;
    while (size < sizeof(bytes)) {
        const auto count = read(fd.get(), bytes + size, sizeof(bytes) - size);
        if (count < 0 && errno == EINTR)
            continue;
        if (count < 0)
            return "Unknown";
        if (!count)
            break;
        size += static_cast<std::size_t>(count);
    }
    if (!size || (size == 2 && bytes[1] != '\n'))
        return "Unknown";
    if (bytes[0] == '0')
        return "Permissive";
    return bytes[0] == '1' ? "Enforcing" : "Unknown";
}

}  // namespace

namespace {
PreparedConfig current_config() {
    PreparedConfig config;
    std::string error;
    read_config_file(config_file().string(), config, error);  // struct defaults on miss
    return config;
}

mount::module_runtime::Snapshot module_runtime_snapshot() {
    return mount::module_runtime::read_snapshot_observed([]() {
        mount::module_runtime::KasumiObservation observation;
        const auto rules = kasumi::read_active_rules();
        observation.ok = rules.ok;
        observation.enabled = rules.enabled;
        observation.text = rules.text;
        if (!rules.ok) {
            observation.error_code = rules.last_errno == EOVERFLOW ? "kasumi_rules_truncated"
                                                                   : "kasumi_rules_unreadable";
            observation.error = std::strerror(rules.last_errno != 0 ? rules.last_errno : EIO);
        }
        return observation;
    });
}

int print_storage_json(output::Context& destination) {
    const auto config = current_config();
    const std::string mirror_base = mount::storage::current_mirror_dir(config);

    // Report the active backend's storage base (tmpfs/ext4/erofs): the shared
    // mirror root if mounted, else the Magic Mount work tmpfs, else fall back
    // to the host /data filesystem. Loop-backed ext4/EROFS uses a loop-device
    // source, so the mirror is identified by mountpoint rather than source.
    mount_table::Table mounts;
    int error = 0;
    if (!mounts.prepare_file("/proc/self/mountinfo", error)) {
        output::err(destination, "mount table read failed: ", std::strerror(error), '\n');
        return 1;
    }
    std::string_view mode = "host";
    const auto default_target = data_dir();
    const char* target = default_target.c_str();
    mounts.consume([&](const mount_table::Entry& m) noexcept {
        if (m.mount_point == mirror_base ||
            (m.source == config.mount_source && m.mount_point == config.work_dir)) {
            mode = m.fstype;
            target = m.mount_point.data();  // decoded token is explicitly terminated
            return false;
        }
        return true;
    });

    const auto numbers = storage_summary::read(target);
    if (numbers.measured == 0) {
        output::out(destination, "{\"error\":\"not mounted\"}\n");
        return 0;
    }

    output::out(destination, "{\"size\":\"");
    if (!write_human_bytes(destination.out, numbers.total) ||
        !destination.out.append("\",\"used\":\"") ||
        !write_human_bytes(destination.out, numbers.used) ||
        !destination.out.append("\",\"avail\":\"") ||
        !write_human_bytes(destination.out, numbers.avail)) {
        destination.error = ENOBUFS;
        return 1;
    }
    output::out(destination, "\",\"percent\":", static_cast<int>(numbers.percent),
                ",\"mode\":", bounded::quoted(mode), "}\n");
    return 0;
}

int print_partitions_json(output::Context& destination) {
    PreparedInput mounts;
    int error = 0;
    if (!mounts.prepare_file("/proc/mounts", error, PreparedInput::maximum)) {
        output::err(destination, "partition table read failed: ", std::strerror(error), '\n');
        return 1;
    }
    const auto readonly = mount_table::read_permissions(mounts.view(), partition_paths);
    output::out(destination, "[");
    for (std::size_t i = 0; i < builtin_partitions().size(); ++i) {
        const auto& name = builtin_partitions()[i];
        const auto* mount_point = partition_paths[i];
        if (i > 0) {
            output::out(destination, ",");
        }
        // lstat initializes every field consumed below on success.
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-member-init)
        struct stat info;
        const int status = lstat(mount_point, &info);
        if (status && errno != ENOENT && errno != ENOTDIR) {
            output::err(destination, "partition metadata read failed\n");
            return 1;
        }
        const bool symlink = status == 0 && S_ISLNK(info.st_mode);
        output::out(destination, "{", "\"name\":", bounded::quoted(name), ",",
                    "\"mount_point\":", bounded::quoted(mount_point), ",", "\"fs_type\":\"\",",
                    "\"is_read_only\":", (readonly[i] ? "true" : "false"), ",",
                    "\"exists_as_symlink\":", (symlink ? "true" : "false"), "}");
    }
    output::out(destination, "]");
    return 0;
}

int print_features_json(output::Context& destination, int bitmask) {
    const auto names = kasumi::feature_names(bitmask);
    output::out(destination, "{\"bitmask\":", bitmask, ",\"names\":");
    print_string_array(destination, names);
    output::out(destination, "}");
    return 0;
}

int print_feature_diagnostics_json(output::Context& destination) {
    const auto version = kasumi::version_info();
    const bool available = version.status == kasumi::Status::Available;
    const int installed = available ? kasumi::features() : 0;
    const auto rules = available ? kasumi::read_active_rules() : kasumi::ActiveRulesSnapshot{};
    const std::string hooks = available ? kasumi::hooks() : std::string{};
    const auto config = current_config();

    const auto trailing_flags = [](std::string_view line) {
        const auto pos = line.find_last_of(' ');
        if (pos == std::string_view::npos)
            return 0UL;
        const auto text = line.substr(pos + 1);
        unsigned long value = 0;
        const auto parsed = std::from_chars(text.data(), text.data() + text.size(), value);
        return parsed.ec == std::errc{} ? value : 0UL;
    };
    unsigned int enabled_mask = 0;
    std::size_t hide_count = 0;
    std::size_t merge_count = 0;
    std::size_t bypass_count = 0;
    std::size_t xattr_count = 0;
    if (rules.ok) {
        std::istringstream input(rules.text);
        std::string line;
        while (std::getline(input, line)) {
            if (line.rfind("feature_mask ", 0) == 0) {
                char* end = nullptr;  // NOLINT(misc-const-correctness)
                const unsigned long value = std::strtoul(line.c_str() + 13, &end, 0);
                if (end != line.c_str() + 13)
                    enabled_mask = static_cast<unsigned int>(value);
            } else if (line.rfind("add ", 0) == 0) {
                if (trailing_flags(line) & KSM_RULE_BYPASS_POLICY)
                    ++bypass_count;
            } else if (line.rfind("hide ", 0) == 0) {
                ++hide_count;
                if (trailing_flags(line) & KSM_RULE_BYPASS_POLICY)
                    ++bypass_count;
            } else if (line.rfind("merge ", 0) == 0) {
                ++merge_count;
                if (trailing_flags(line) & KSM_RULE_BYPASS_POLICY)
                    ++bypass_count;
            } else if (line.rfind("hide_xattr_sb ", 0) == 0) {
                ++xattr_count;
            }
        }
    }
    const auto hook_line = [&](std::string_view needle) {
        const auto pos = hooks.find(needle);
        if (pos == std::string::npos)
            return std::string{};
        auto start = hooks.rfind('\n', pos);
        start = start == std::string::npos ? 0 : start + 1;
        auto end = hooks.find('\n', pos);
        if (end == std::string::npos)
            end = hooks.size();
        return hooks.substr(start, end - start);
    };
    const auto hook_flag = [](std::string_view line, std::string_view key) {
        const auto pos = line.find(key);
        if (pos == std::string_view::npos)
            return false;
        const auto value = pos + key.size();
        return value < line.size() && line[value] == '1';
    };
    struct Row {
        const char* id;
        bool supported;
        bool configured;
        bool enabled;
        bool readable;
        std::string evidence;
    };
    std::vector<Row> rows;
    const auto details = [](const char* state, const std::string& detail) {
        if (detail.empty())
            return std::string(state);
        return std::string(state) + "; " + detail;
    };
    const auto kernel_row = [&](const char* id, int bit, bool configured,
                                const std::string& detail) {
        const bool supported = available && (installed & bit) != 0;
        const bool enabled = supported && (enabled_mask & bit) != 0;
        std::string state;
        if (!available)
            state = "Kasumi Next unavailable";
        else if (!supported)
            state = "not advertised by kernel";
        else if (!rules.ok)
            state = "runtime rule state unavailable";
        else if (!configured)
            state = "switched off in config";
        else if (!enabled)
            state = "kernel feature bit is off";
        else
            state = "active";
        rows.push_back({id, supported, configured, enabled, available && rules.ok,
                        details(state.c_str(), detail)});
    };

    // Counts come from the kernel's LIST_RULES reply. Never print a zero when
    // that reply was not readable: zero would look like "no rules".
    const auto rule_count_detail = [&](const char* label, std::size_t count) {
        if (!rules.ok)
            return std::string("kernel rule list unreadable");
        return std::string("kernel rule list readable; ") + label + "=" + std::to_string(count) +
               " applied";
    };
    kernel_row("safe_rule_retire", KSM_FEATURE_SAFE_RULE_RETIRE, config.enable_safe_rule_retire,
               {});
    kernel_row("rule_bypass", KSM_FEATURE_RULE_BYPASS, config.enable_rule_bypass,
               rule_count_detail("bypass_rules", bypass_count));
    kernel_row("managed_hide", KSM_FEATURE_MANAGED_HIDE, config.enable_managed_hide,
               rule_count_detail("hide_rules", hide_count));
    kernel_row("mount_hide", KSM_FEATURE_MOUNT_HIDE, config.enable_mount_hide,
               hook_line("mount projection:"));
    kernel_row("maps_spoof", KSM_FEATURE_MAPS_SPOOF, config.enable_maps_spoof,
               hook_line("maps/smaps:"));
    kernel_row("statfs_spoof", KSM_FEATURE_STATFS_SPOOF, config.enable_statfs_spoof,
               hook_line("statfs/fstatfs:"));
    kernel_row("kstat_spoof", KSM_FEATURE_KSTAT_SPOOF, config.enable_kstat_spoof,
               std::string("configured kstat_rules=") +
                   std::to_string(config.kasumi_kstat_rules.size()) +
                   (rules.ok ? "; kernel list has no runtime kstat count"
                             : "; kernel rule list unreadable"));
    kernel_row("merge_dir", KSM_FEATURE_MERGE_DIR, config.enable_merge_dir,
               rule_count_detail("merge_rules", merge_count));
    kernel_row("overlay_xattr_hide", KSM_FEATURE_OVERLAY_XATTR_HIDE,
               config.enable_overlay_xattr_hide,
               rule_count_detail("xattr_superblocks", xattr_count));
    kernel_row("selinux_fix", KSM_FEATURE_SELINUX_FIX, config.enable_selinux_fix,
               hook_line("SELinux Guard:"));
    kernel_row("process_camo", KSM_FEATURE_PROCESS_CAMO, config.enable_process_camo,
               hook_line("camo"));
    kernel_row("property_spoof", KSM_FEATURE_PROPERTY_SPOOF, config.enable_property_spoof,
               hook_line("property"));
    {
        const std::string uname_hook = hook_line("uname_spoof:");
        const bool supported = available && (installed & KSM_FEATURE_UNAME_SPOOF) != 0;
        const bool uname_enabled = supported && hook_flag(uname_hook, "enabled=");
        std::string state;
        if (!available)
            state = "Kasumi Next unavailable";
        else if (!supported)
            state = "not advertised by kernel";
        else if (!rules.ok)
            state = "runtime rule state unavailable";
        else if (!config.enable_uname_spoof)
            state = "switched off in config";
        else if (!uname_enabled)
            state = "independent uname switch is off";
        else
            state = "active";
        rows.push_back({"uname_spoof", supported, config.enable_uname_spoof, uname_enabled,
                        available && rules.ok, details(state.c_str(), uname_hook)});
    }
    kernel_row("cmdline_spoof", KSM_FEATURE_CMDLINE_SPOOF, config.enable_cmdline_spoof,
               hook_line("cmdline"));
    kernel_row("whiteout", KSM_FEATURE_WHITEOUT, config.enable_whiteout, hook_line("whiteout"));
    kernel_row("statx_override", KSM_FEATURE_STATX_OVERRIDE, config.enable_statx_override,
               hook_line("statx"));
    kernel_row("dpath_clean", KSM_FEATURE_DPATH_CLEAN, config.enable_dpath_clean,
               hook_line("d_path"));

    const bool quiesce_supported = available && (installed & KSM_FEATURE_QUIESCE) != 0;
    rows.push_back({"quiesce", quiesce_supported, config.enable_quiesce,
                    quiesce_supported && config.enable_quiesce, true,
                    std::string("capability=") + (quiesce_supported ? "supported" : "missing") +
                        "; unload_handshake=" + (config.enable_quiesce ? "on" : "off")});
    const bool stealth_enabled =
        available && rules.ok && rules.text.find("stealth enabled") != std::string::npos;
    rows.push_back({"stealth", available, config.enable_stealth, stealth_enabled,
                    available && rules.ok,
                    stealth_enabled ? "stealth enabled in kernel" : "stealth line not reported"});

    output::out(destination, "{\"available\":", (available ? "true" : "false"),
                ",\"installed_mask\":", installed, ",\"enabled_mask\":", enabled_mask,
                ",\"features\":[");
    for (std::size_t i = 0; i < rows.size(); ++i) {
        const auto& row = rows[i];
        const bool ok = row.supported && row.configured && row.enabled;
        const char* status = "disabled";
        if (!row.supported) {
            status = "unsupported";
        } else if (!row.readable) {
            status = "unknown";
        } else if (ok) {
            status = "ok";
        }
        output::out(destination, i ? "," : "", "{\"id\":", bounded::quoted(row.id),
                    ",\"supported\":", (row.supported ? "true" : "false"),
                    ",\"configured\":", (row.configured ? "true" : "false"),
                    ",\"enabled\":", (row.enabled ? "true" : "false"),
                    ",\"status\":", bounded::quoted(status),
                    ",\"evidence\":", bounded::quoted(row.evidence), "}");
    }
    output::out(destination, "]}\n");
    return 0;
}
}  // namespace

#if !defined(KAGAMI_EMBEDDED)
namespace {
void print_lkm_unload_status_json(output::Context& destination) {
    const auto unload = lkm::unload_status();
    const auto& quiesce = unload.quiesce;
    output::out(
        destination, "{", "\"attempted\":", (unload.attempted ? "true" : "false"), ",",
        "\"quiesce_supported\":", (unload.quiesce_supported ? "true" : "false"), ",",
        "\"capability_errno\":", unload.capability_errno, ",",
        "\"delete_errno\":", unload.delete_errno, ",", "\"quiesce\":{",
        "\"ok\":", (quiesce.ok ? "true" : "false"), ",", "\"errno\":", quiesce.last_errno, ",",
        "\"version\":", quiesce.version, ",", "\"size\":", quiesce.size, ",",
        "\"flags\":", quiesce.flags, ",", "\"state\":", static_cast<std::uint32_t>(quiesce.state),
        ",", "\"busy_mask\":", quiesce.busy_mask, ",", "\"pending_getfd\":", quiesce.pending_getfd,
        ",", "\"pending_marker\":", quiesce.pending_marker, ",",
        "\"pending_redirect\":", quiesce.pending_redirect, ",",
        "\"live_proc_proxy\":", quiesce.live_proc_proxy, ",",
        "\"live_file_view\":", quiesce.live_file_view, ",",
        "\"control_files\":", quiesce.control_files, ",", "\"module_refs\":", quiesce.module_refs,
        ",", "\"err\":", quiesce.err, "}}");
}
}  // namespace

#endif

namespace {
const char* policy_owner_name(kasumi::PolicyOwner owner) {
    switch (owner) {
    case kasumi::PolicyOwner::Auto:
        return "auto";
    case kasumi::PolicyOwner::KernelSU:
        return "kernelsu";
    case kasumi::PolicyOwner::APatch:
        return "apatch";
    case kasumi::PolicyOwner::Magisk:
        return "magisk";
    case kasumi::PolicyOwner::Manual:
        return "manual";
    case kasumi::PolicyOwner::Disabled:
        return "disabled";
    }
    return "unknown";
}

bool parse_policy_owner(const std::string& value, kasumi::PolicyOwner& owner) {
    if (value == "auto") {
        owner = kasumi::PolicyOwner::Auto;
    } else if (value == "kernelsu" || value == "ksu") {
        owner = kasumi::PolicyOwner::KernelSU;
    } else if (value == "apatch") {
        owner = kasumi::PolicyOwner::APatch;
    } else if (value == "manual") {
        owner = kasumi::PolicyOwner::Manual;
    } else if (value == "disabled" || value == "off") {
        owner = kasumi::PolicyOwner::Disabled;
    } else {
        return false;
    }
    return true;
}

std::string policy_uid_list_name(kasumi::PolicyUidList list) {
    switch (list) {
    case kasumi::PolicyUidList::Allow:
        return "allow";
    case kasumi::PolicyUidList::Deny:
        return "deny";
    case kasumi::PolicyUidList::All:
        return "all";
    }
    return "unknown";
}

bool parse_policy_uid_list(const std::string& value, kasumi::PolicyUidList& list) {
    if (value == "allow" || value == "allowlist") {
        list = kasumi::PolicyUidList::Allow;
    } else if (value == "deny" || value == "denylist") {
        list = kasumi::PolicyUidList::Deny;
    } else if (value == "all") {
        list = kasumi::PolicyUidList::All;
    } else {
        return false;
    }
    return true;
}
}  // namespace

namespace {
template <typename Mutation>
bool mutate_policy_preserving_enabled(output::Context& destination,
                                      const kasumi::PolicyState& state,
                                      const std::string& operation, const Mutation& mutation) {
    const auto capabilities = kasumi::control_capabilities();
    if (!capabilities.ok) {
        errno = capabilities.last_errno;
        output::err(destination, "failed to query Kasumi Next policy capabilities\n");
        return false;
    }
    (void)state;
    const bool changed = mutation();
    const int mutation_errno = errno;
    if (!changed) {
        errno = mutation_errno;
        output::err(destination, "failed to ", operation, ": ", std::strerror(mutation_errno),
                    "\n");
        return false;
    }
    return true;
}

std::uint32_t parse_policy_flags(Arguments args, std::size_t start, std::uint32_t fallback) {
    if (start >= args.size()) {
        return fallback;
    }
    std::uint32_t flags = 0;
    for (std::size_t i = start; i < args.size(); ++i) {
        const std::string_view value = args[i];
        if (value == "allow" || value == "allow-uids") {
            flags |= KSM_POLICY_FLAG_USE_ALLOW_UIDS;
        } else if (value == "deny" || value == "deny-uids") {
            flags |= KSM_POLICY_FLAG_USE_DENY_UIDS;
        } else if (value == "isolated" || value == "include-isolated") {
            flags |= KSM_POLICY_FLAG_INCLUDE_ISOLATED_UIDS;
        } else if (value.rfind("0x", 0) == 0) {
            flags |= static_cast<std::uint32_t>(std::strtoul(args[i].c_str(), nullptr, 0));
        }
    }
    return flags;
}

bool parse_uid_values(Arguments args, std::size_t start, std::vector<std::uint32_t>& uids) {
    uids.clear();
    for (std::size_t i = start; i < args.size(); ++i) {
        const std::string_view text = args[i];
        unsigned long value;
        errno = 0;
        if (!parse_unsigned(text.substr(0, text.find('\0')), value) || value > UINT32_MAX)
            return false;
        uids.push_back(static_cast<std::uint32_t>(value));
    }
    return true;
}

bool prepare_uid_csv(std::string_view value, bounded::Array<std::uint32_t>& storage,
                     bounded::Span<std::uint32_t>& uids) noexcept {
    if (value.empty() || value == "-") {
        uids = {};
        return true;
    }
    const auto capacity = static_cast<std::size_t>(std::count(value.begin(), value.end(), ',')) + 1;
    if (!storage.prepare_array(capacity, 65536)) {
        errno = ENOMEM;
        return false;
    }
    auto remaining = value;
    while (!remaining.empty()) {
        const auto comma = remaining.find(',');
        const auto item = remaining.substr(0, comma);
        unsigned long uid;
        if (!parse_unsigned(item.substr(0, item.find('\0')), uid, 10) || uid == 0 ||
            uid > UINT32_MAX || !storage.append(static_cast<std::uint32_t>(uid)))
            return false;
        if (comma == std::string_view::npos)
            break;
        remaining.remove_prefix(comma + 1);
    }
    auto* first = storage.data();
    auto* last = first + storage.size();
    std::sort(first, last);
    const auto* unique = std::unique(first, last);
    uids = {first, static_cast<std::size_t>(unique - first)};
    return true;
}

void print_roots_json(output::Context& destination, std::uint32_t roots) {
    std::vector<std::string> names;
    if (roots & (1U << 0)) {
        names.emplace_back("kernelsu");
    }
    if (roots & (1U << 1)) {
        names.emplace_back("kernelsu_redirect");
    }
    if (roots & (1U << 2)) {
        names.emplace_back("apatch");
    }
    if (roots & (1U << 3)) {
        names.emplace_back("magisk");
    }
    if (roots & (1U << 4)) {
        names.emplace_back("multi");
    }
    if (roots & (1U << 5)) {
        names.emplace_back("non_root");
    }
    output::out(destination, "{\"bitmask\":", roots, ",\"names\":");
    print_string_array(destination, names);
    output::out(destination, "}");
}

void print_policy_flags_json(output::Context& destination, std::uint32_t flags) {
    output::out(destination, "{", "\"bitmask\":", flags, ",", "\"use_allow_uids\":",
                ((flags & KSM_POLICY_FLAG_USE_ALLOW_UIDS) ? "true" : "false"), ",",
                "\"use_deny_uids\":", ((flags & KSM_POLICY_FLAG_USE_DENY_UIDS) ? "true" : "false"),
                ",", "\"include_isolated_uids\":",
                ((flags & KSM_POLICY_FLAG_INCLUDE_ISOLATED_UIDS) ? "true" : "false"), "}");
}

const char* policy_scope_name(std::uint32_t scope) {
    if (scope == KSM_POLICY_SCOPE_NONE)
        return "none";
    if (scope == KSM_POLICY_SCOPE_VIEW)
        return "view";
    if (scope == KSM_POLICY_SCOPE_SPOOF)
        return "spoof";
    return "unknown";
}

int print_policy_uid_check_json(output::Context& destination, std::uint32_t uid) {
    const auto check = kasumi::query_policy_uid(uid);
    output::out(destination, "{", "\"ok\":", (check.ok ? "true" : "false"), ",",
                "\"errno\":", check.last_errno, ",", "\"err\":", check.err, ",",
                "\"api_version\":", check.version, ",", "\"uid\":", check.uid, ",",
                "\"owner\":", bounded::quoted(policy_owner_name(check.owner)), ",",
                "\"effective_owner\":", bounded::quoted(policy_owner_name(check.effective_owner)),
                ",", "\"scope\":", bounded::quoted(policy_scope_name(check.scope)), ",",
                "\"flags\":");
    print_policy_flags_json(destination, check.flags);
    output::out(destination, ",\"enabled\":", (check.enabled ? "true" : "false"), ",",
                "\"in_allow\":", (check.in_allow ? "true" : "false"), ",",
                "\"in_deny\":", (check.in_deny ? "true" : "false"), ",",
                "\"provider_live\":", (check.provider_live ? "true" : "false"), ",",
                "\"provider_result\":", check.provider_result, "}\n");
    return check.ok ? 0 : 1;
}

int print_policy_json(output::Context& destination) {
    const auto snapshot = kasumi::policy_snapshot();
    const auto& state = snapshot.state;

    output::out(destination, "{", "\"ok\":", (state.ok ? "true" : "false"), ",",
                "\"errno\":", state.last_errno, ",", "\"err\":", state.err, ",",
                "\"api_version\":", state.version, ",", "\"generation\":", state.generation, ",",
                "\"enabled\":", (state.enabled ? "true" : "false"), ",",
                "\"owner\":", bounded::quoted(policy_owner_name(state.owner)), ",",
                "\"effective_owner\":", bounded::quoted(policy_owner_name(state.effective_owner)),
                ",", "\"flags\":");
    print_policy_flags_json(destination, state.flags);
    output::out(destination, ",\"detected_roots\":");
    print_roots_json(destination, state.detected_roots);
    output::out(destination, ",\"allow_count\":", state.allow_count,
                ",\"deny_count\":", state.deny_count, ",\"max_uid_count\":", state.max_uid_count,
                ",\"allow_uids\":");
    print_u32_array(destination, snapshot.allow_uids);
    output::out(destination, ",\"deny_uids\":");
    print_u32_array(destination, snapshot.deny_uids);
    output::out(destination, "}\n");
    return state.ok ? 0 : 1;
}

int print_kasumi_snapshot_json(output::Context& destination) {
    const auto version = kasumi::version_info();
    const bool available = version.status == kasumi::Status::Available;
    const int bitmask = available ? kasumi::features() : 0;
    const std::string hook_text = available ? kasumi::hooks() : "";
    const auto policy_snapshot = available ? kasumi::policy_snapshot() : kasumi::PolicySnapshot{};
    const auto& policy = policy_snapshot.state;
    const auto config = current_config();

    output::out(destination, "{", "\"transport\":\"daemon\",",
                "\"available\":", (available ? "true" : "false"), ",",
                "\"status\":", static_cast<int>(version.status), ",",
                "\"expected_protocol\":", version.expected_protocol, ",",
                "\"kernel_protocol\":", version.kernel_protocol, ",",
                "\"uid\":", version.process_uid, ",", "\"euid\":", version.process_euid, ",",
                "\"last_errno\":", version.last_errno, ",", "\"last_error\":",
                bounded::quoted(version.last_errno == 0 ? "" : std::strerror(version.last_errno)),
                ",", "\"modules_visible\":", (version.modules_visible ? "true" : "false"), ",",
                "\"mount_base\":", bounded::quoted(mount::storage::current_mirror_dir(config)), ",",
                "\"features\":{\"bitmask\":", bitmask, ",\"names\":");
    print_string_array(destination, kasumi::feature_names(bitmask));
    output::out(destination, "},\"hooks\":", bounded::quoted(hook_text), ",", "\"policy\":{",
                "\"ok\":", (policy.ok ? "true" : "false"), ",", "\"errno\":", policy.last_errno,
                ",", "\"err\":", policy.err, ",", "\"api_version\":", policy.version, ",",
                "\"generation\":", policy.generation, ",",
                "\"enabled\":", (policy.enabled ? "true" : "false"), ",",
                "\"owner\":", bounded::quoted(policy_owner_name(policy.owner)), ",",
                "\"effective_owner\":", bounded::quoted(policy_owner_name(policy.effective_owner)),
                ",", "\"flags\":", policy.flags, ",", "\"detected_roots\":", policy.detected_roots,
                ",", "\"allow_count\":", policy.allow_count, ",",
                "\"deny_count\":", policy.deny_count, ",",
                "\"max_uid_count\":", policy.max_uid_count, ",", "\"allow_uids\":");
    print_u32_array(destination, policy_snapshot.allow_uids);
    output::out(destination, ",\"deny_uids\":");
    print_u32_array(destination, policy_snapshot.deny_uids);
    output::out(destination, "}}\n");
    return 0;
}

int apply_config_file(output::Context& destination, const fs::path& path,
                      bool kernel_state_lost = false, bool force_enable = false) {
#if defined(KAGAMI_EMBEDDED)
    if (path.lexically_normal() != config_file().lexically_normal()) {
        errno = EINVAL;
        output::err(destination, "Embedded configuration must stay in ", config_file(), '\n');
        return 1;
    }
#endif
    PreparedConfig config;
    std::string error;
    if (!read_config_file(path.string(), config, error)) {
        output::err(destination, error, "\n");
        return 1;
    }
    if (force_enable) {
        config.kasumi_enabled = true;
    }
    if (!config.kasumi_enabled) {
        if (kasumi::module_loaded() || kasumi::is_available()) {
            if (!mount::kasumi::apply_uname_config(config, error)) {
                output::err(destination, error, "\n");
                return 1;
            }
            if (!mount::kasumi::deactivate(error)) {
                output::err(destination, error, "\n");
                return 1;
            }
        }
        return 0;
    }
    if (!kasumi::is_available()) {
        output::err(destination, "Kasumi Next is unavailable\n");
        return 1;
    }
    if (!mount::kasumi::apply_uname_config(config, error)) {
        output::err(destination, error, "\n");
        return 1;
    }

    // Rebuild module mappings only when this boot already established that
    // Kasumi owns them. A first post-boot load may follow an Overlay/Magic
    // fallback and must not migrate or stack backends underneath live mounts.
    if (mount::kasumi::has_replayable_mappings() &&
        (kernel_state_lost || !mount::kasumi::is_active())) {
        if (!mount::refresh_kasumi_modules(config)) {
            output::err(destination, "failed to replay persisted Kasumi Next configuration\n");
            return 1;
        }
        return print_policy_json(destination);
    }

    bool atomic_applied = false;
    if (!mount::kasumi::apply_atomic_config(config, error, atomic_applied)) {
        output::err(destination, error, "\n");
        return 1;
    }
    if (atomic_applied) {
        return print_policy_json(destination);
    }

    if (!mount::kasumi::apply_policy_config(config.policy, error)) {
        std::string cleanup_error;
        (void)mount::kasumi::disable_control_state(cleanup_error);
        output::err(destination, error, "\n");
        return 1;
    }
    if (!mount::kasumi::restore_persisted_hide_rules(error)) {
        std::string cleanup_error;
        (void)mount::kasumi::disable_control_state(cleanup_error);
        output::err(destination, error, "\n");
        return 1;
    }
    if (!mount::kasumi::apply_feature_config(config, error)) {
        std::string cleanup_error;
        (void)mount::kasumi::disable_control_state(cleanup_error);
        output::err(destination, error, "\n");
        return 1;
    }
    if (!mount::fsutil::run_in_init_mount_ns(
            [&]() { return mount::overlay::restore_xattr_hiding(config); })) {
        std::string cleanup_error;
        (void)mount::kasumi::disable_control_state(cleanup_error);
        output::err(destination, "failed to restore OverlayFS xattr hiding\n");
        return 1;
    }
    if (!kasumi::set_enabled(true)) {
        std::string cleanup_error;
        (void)mount::kasumi::disable_control_state(cleanup_error);
        output::err(destination, "failed to enable Kasumi Next after config apply\n");
        return 1;
    }
    return print_policy_json(destination);
}

void print_backend_statuses_json(output::Context& destination,
                                 const std::vector<mount::BackendStatus>& statuses) {
    output::out(destination, "[");
    for (std::size_t i = 0; i < statuses.size(); ++i) {
        const auto& status = statuses[i];
        if (i > 0) {
            output::out(destination, ",");
        }
        output::out(destination, "{",
                    "\"kind\":", bounded::quoted(mount::backend_kind_name(status.kind)), ",",
                    "\"name\":", bounded::quoted(status.name), ",",
                    "\"available\":", (status.available ? "true" : "false"), ",",
                    "\"preferred\":", (status.preferred ? "true" : "false"), ",",
                    "\"detail\":", bounded::quoted(status.detail), "}");
    }
    output::out(destination, "]");
}

void print_backend_statuses_json(output::Context& destination) {
    print_backend_statuses_json(destination, mount::backend_statuses());
}

mount::diagnostics::MountStage current_mount_stage() {
    auto stage = mount::diagnostics::read_mount_stage_selected(
        runtime_data_dir() / "run" / "mount-stage", runtime_boot_id());
    std::error_code error;
    if (!std::filesystem::exists(runtime_data_dir() / "diagnostic-logging.enabled", error)) {
        stage.phase.clear();
    }
    return stage;
}

// Diagnostic only: look at a bounded, local journal and the currently visible
// mount identity. Never detach based on this sample.
mount::diagnostics::CleanupPreview sample_cleanup(const fs::path& journal, std::string_view boot) {
    const int fd = open(journal.c_str(), O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOFOLLOW);
    if (fd < 0) {
        return {};
    }
    struct stat metadata{};
    if (fstat(fd, &metadata) != 0 || !S_ISREG(metadata.st_mode)) {
        close(fd);
        return {};
    }
    std::string content;
    char block[1024];
    ssize_t count;
    do {
        count = read(fd, block, sizeof(block));
        if (count > 0) {
            content.append(block, static_cast<std::size_t>(count));
        }
    } while (count > 0 && content.size() <= mount::diagnostics::max_cleanup_journal_bytes);
    close(fd);
    if (count != 0) {
        return {};
    }
    return mount::diagnostics::preview_cleanup_selected(
        content, boot, [](const std::string& target, uint64_t id, uint64_t device, uint64_t inode) {
            return mount::fsutil::mount_matches({"/proc/1/root" + target, id, device, inode});
        });
}

void print_boot_mount_diagnostics(output::Context& destination) {
    const auto boot = runtime_boot_id();
    const auto path = runtime_data_dir() / "run";
    int observed = 0;
    int failed = 0;
    const auto emit = [&](const char* backend) {
        const auto result_path = path / (std::string("mount-result-") + backend);
        const auto result = [&] {
            if (std::string_view(backend) == "magic" || std::string_view(backend) == "overlay")
                return mount::diagnostics::read_ordinary_backend_selected(result_path, boot);
            std::ifstream input(result_path);
            return mount::diagnostics::read_result(input, boot);
        }();
        output::out(destination, bounded::quoted(backend), ":");
        if (!result) {
            output::out(destination, "null");
            return;
        }
        ++observed;
        if (result->state == "failed")
            ++failed;
        output::out(destination, "{\"state\":", bounded::quoted(result->state));
        if (result->cleanup_incomplete) {
            output::out(destination, ",\"cleanup_incomplete\":true");
            const std::string_view name(backend);
            if (name == "magic" || name == "overlay") {
                const auto evidence = sample_cleanup(
                    path / (name == "magic" ? "magic_mounts.list" : "overlay_mounts.list"), boot);
                output::out(destination,
                            ",\"cleanup_preview\":{\"status\":", bounded::quoted(evidence.status),
                            ",\"retained\":", evidence.retained,
                            ",\"unmatched\":", evidence.unmatched, "}");
            }
        }
        if (std::string_view(backend) == "magic" && result->state != "failed")
            output::out(destination, ",\"module_symlinks_created\":", result->symlinks_created);
        output::out(destination, "}");
    };
    const auto stage = current_mount_stage();
    output::out(destination,
                ",\"bootMount\":{\"mount_stage_result\":", bounded::quoted(stage.result),
                ",\"mount_phase\":", bounded::quoted(stage.phase), ",\"backends\":{");
    emit("magic");
    output::out(destination, ",");
    emit("overlay");
    output::out(destination, ",");
    emit("kasumi");
    output::out(destination, "},\"observed_backends\":", observed,
                ",\"failed_backends\":", observed > 0 ? std::to_string(failed) : "null", "}");
}

int print_system_json(output::Context& destination) {
    const auto version = kasumi::version_info();
    const int bitmask = version.status == kasumi::Status::Available ? kasumi::features() : 0;
    const std::string hook_text =
        version.status == kasumi::Status::Available ? kasumi::hooks() : "";

    // Count our live mounts (our mount source) for the stats panel.
    const auto config = current_config();
    auto owned_paths = mount::magic::active_mounts(config);
    // The legacy journal's ownership filter historically used the default
    // source in backend_statuses(). Preserve it for a non-default source.
    const auto magic_count = config.mount_source == Config{}.mount_source
                                 ? owned_paths.size()
                                 : mount::magic::active_mounts(Config{}).size();
    auto overlay_paths = mount::overlay::active_mounts(config);
    std::sort(owned_paths.begin(), owned_paths.end());
    std::sort(overlay_paths.begin(), overlay_paths.end());
    mount_table::Table mounts;
    int error = 0;
    if (!mounts.prepare_file("/proc/self/mountinfo", error)) {
        output::err(destination, "mount table read failed: ", std::strerror(error), '\n');
        return 1;
    }
    mount::diagnostics::LiveCounts live;
    mounts.consume([&](const mount_table::Entry& m) noexcept {
        if (m.source == config.mount_source ||
            std::binary_search(owned_paths.begin(), owned_paths.end(), m.mount_point) ||
            std::binary_search(overlay_paths.begin(), overlay_paths.end(), m.mount_point)) {
            live.observe(m.mount_point, m.fstype);
        }
        return true;
    });

    std::optional<std::size_t> kasumi_paths;
    if (version.status == kasumi::Status::Available) {
        auto rules = kasumi::read_active_rules();
        mount::module_runtime::KasumiObservation observation;
        observation.ok = rules.ok;
        observation.enabled = rules.enabled;
        observation.text = std::move(rules.text);
        kasumi_paths = mount::module_runtime::count_mapped_paths(observation);
    } else if (version.status == kasumi::Status::NotPresent) {
        kasumi_paths = 0;
    }

    PreparedInput kernel;
    if (!kernel.prepare_file("/proc/version", error)) {
        output::err(destination, "kernel version read failed: ", std::strerror(error), '\n');
        return 1;
    }
    output::out(
        destination, "{", "\"kernel\":", bounded::quoted(kernel_release(kernel.view())), ",",
        "\"selinux\":", bounded::quoted(selinux_status()), ",",
        "\"mount_base\":", bounded::quoted(mount::storage::current_mirror_dir(config)), ",",
        "\"kasumi_available\":", (version.status == kasumi::Status::Available ? "true" : "false"),
        ",", "\"kasumi_status\":", static_cast<int>(version.status), ",",
        "\"hooks\":", bounded::quoted(hook_text), ",", "\"features\":");
    print_features_json(destination, bitmask);
    output::out(
        destination, ",\"mountStats\":{\"total_mounts\":", live.total,
        ",\"successful_mounts\":", live.total, ",\"files_mounted\":", live.files,
        ",\"dirs_mounted\":", live.directories, ",\"unclassified_mounts\":", live.unclassified,
        ",\"tmpfs_mounts\":", live.tmpfs, ",\"overlayfs_mounts\":", live.overlay,
        ",\"kasumi_mapped_paths\":", kasumi_paths ? std::to_string(*kasumi_paths) : "null", "}");
    print_boot_mount_diagnostics(destination);
    output::out(destination, ",\"detectedPartitions\":");
    if (print_partitions_json(destination) != 0)
        return 1;
    output::out(destination, ",\"backends\":");
    print_backend_statuses_json(destination,
                                mount::backend_statuses(version, static_cast<int>(magic_count)));
    output::out(destination, "}\n");
    return 0;
}

int print_meta_json(output::Context& destination) {
    std::error_code ec;
    const auto link = runtime_modules_dir().parent_path() / "metamodule";
    auto selected = fs::read_symlink(link, ec);
    std::string module;
    if (!ec) {
        selected = (link.parent_path() / selected).lexically_normal();
        if (selected.parent_path() == runtime_modules_dir() && fs::is_directory(selected, ec) &&
            !ec && !fs::exists(selected / "disable", ec) && !ec &&
            fs::is_regular_file(selected / "metamount.sh", ec) && !ec)
            module = selected.filename().string();
    }
    const auto stage = current_mount_stage();
    output::out(destination, "{", "\"module_id\":\"kagami_mount_lab\",", "\"metamodule\":true,",
                "\"version\":", bounded::quoted(KAGAMI_VERSION), ",",
                "\"selected_metamodule\":", bounded::quoted(module), ",",
                "\"mount_stage_result\":", bounded::quoted(stage.result), ",",
                "\"mount_phase\":", bounded::quoted(stage.phase), ",",
                "\"data_dir\":", bounded::quoted(runtime_data_dir().string()), ",",
                "\"modules_dir\":", bounded::quoted(runtime_modules_dir().string()), ",",
                "\"config_file\":", bounded::quoted(runtime_config_file().string()), ",",
                "\"socket\":", bounded::quoted(runtime_socket_file().string()), ",",
                "\"pid_file\":", bounded::quoted(runtime_pid_file().string()), ",",
                "\"log_file\":", bounded::quoted(runtime_log_file().string()), ",",
                "\"backends\":");
    print_backend_statuses_json(destination);
    const auto run = runtime_data_dir() / "run";
    const auto boot = runtime_boot_id();
    const auto times = mount::diagnostics::read_boot_timing(run, boot);
    if (times.phases_valid) {
        output::out(destination, ",\"boot_timing_ms\":{\"apks\":", times.apks,
                    ",\"hosts\":", times.hosts, ",\"mount\":", times.mount);
        if (times.scan_valid) {
            output::out(destination, ",\"scan\":", times.scan);
        }
        output::out(destination, "}");
    }
    output::out(destination, "}\n");
    return 0;
}

int print_kasumi_version_json(output::Context& destination) {
    const auto version = kasumi::version_info();
    const std::string rules =
        version.status == kasumi::Status::Available ? kasumi::active_rules() : "";
    const auto modules = kasumi::active_modules_from_rules(rules);
    const bool mismatch = version.status == kasumi::Status::KernelTooOld ||
                          version.status == kasumi::Status::ClientTooOld;

    const auto config = current_config();
    output::out(
        destination, "{", "\"backend\":\"kasumi\",",
        "\"protocol_version\":", version.expected_protocol, ",",
        "\"kernel_version\":", version.kernel_protocol, ",",
        "\"kasumi_available\":", (version.status == kasumi::Status::Available ? "true" : "false"),
        ",", "\"protocol_mismatch\":", (mismatch ? "true" : "false"), ",",
        "\"mismatch_message\":", bounded::quoted(mismatch ? "Kasumi Next protocol mismatch" : ""),
        ",", "\"active_modules\":");
    print_string_array(destination, modules);
    output::out(destination,
                ",\"mount_base\":", bounded::quoted(mount::storage::current_mirror_dir(config)),
                "}\n");
    return 0;
}

int print_kasumi_rules_json(output::Context& destination) {
    const auto rules = kasumi::read_active_rules();
    if (!rules.ok) {
        errno = rules.last_errno != 0 ? rules.last_errno : EIO;
        output::err(destination,
                    "failed to read complete Kasumi Next rules: ", std::strerror(errno), '\n');
        return 1;
    }
    std::istringstream lines(rules.text);
    std::string line;
    bool first = true;

    output::out(destination, "[");
    while (std::getline(lines, line)) {
        if (line.empty()) {
            continue;
        }

        std::istringstream parts(line);
        std::string type;
        parts >> type;
        std::transform(type.begin(), type.end(), type.begin(),
                       [](unsigned char c) { return static_cast<char>(std::toupper(c)); });

        if (!first) {
            output::out(destination, ",");
        }
        first = false;

        output::out(destination, "{\"type\":", bounded::quoted(type));
        if (type == "ADD" || type == "MERGE") {
            std::string target;
            std::string source;
            parts >> target >> source;
            output::out(destination, ",\"target\":", bounded::quoted(target),
                        ",\"source\":", bounded::quoted(source));
        } else if (type == "HIDE") {
            std::string path;
            parts >> path;
            output::out(destination, ",\"path\":", bounded::quoted(path));
        } else {
            std::string rest;
            std::getline(parts, rest);
            if (!rest.empty() && rest[0] == ' ') {
                rest.erase(0, 1);
            }
            output::out(destination, ",\"args\":", bounded::quoted(rest));
        }
        if (type == "ADD" || type == "MERGE" || type == "HIDE") {
            unsigned flags = 0;
            parts >> flags;
            output::out(destination,
                        ",\"bypass\":", flags & KSM_RULE_BYPASS_POLICY ? "true" : "false");
        }
        output::out(destination, "}");
    }
    output::out(destination, "]\n");
    return 0;
}

int handle_config(output::Context& destination, Arguments args) {
    const auto sub = arg_or_default(args, 1, "");
    if (sub == "show") {
        PreparedInput input;
        std::string error;
        if (!read_config_json(config_file().string(), input, error, true)) {
            output::err(destination, error, '\n');
            return 1;
        }
        // Validation preserves the original bytes. Insert probed fields only
        // while writing the final output; do not shift or duplicate the input.
        const auto config = input.view();
        const auto brace = config.rfind('}');
        const auto first_key = config.find_first_not_of(" \t\r\n", config.find('{') + 1);
        output::out(
            destination, config.substr(0, brace), first_key == brace ? "" : ",",
            "\"tmpfs_xattr_supported\":", mount::fsutil::tmpfs_xattr_supported() ? "true" : "false",
            ",\"kasumi_available\":", kasumi::is_available() ? "true" : "false",
            config.substr(brace));
        return 0;
    }
    if (sub == "checkpoint" || sub == "checkpoint-diff" || sub == "restore-checkpoint") {
        if (args.size() != (sub == "restore-checkpoint" ? 3U : 2U)) {
            output::err(destination, "unexpected checkpoint arguments\n");
            return 1;
        }
        std::string error;
        const auto path = config_file().string();
        if (sub == "checkpoint-diff") {
            ConfigCheckpoint status;
            if (inspect_config_checkpoint(path, status, error)) {
                output::out(destination, "{\"available\":", status.available ? "true" : "false",
                            ",\"revision\":", bounded::quoted(status.revision),
                            ",\"changed_keys\":[");
                bool first = true;
                for (const auto& key : status.changed_keys) {
                    output::out(destination, first ? "" : ",", bounded::quoted(key));
                    first = false;
                }
                output::out(destination, "],\"changes\":[");
                first = true;
                for (const auto& change : status.changes) {
                    output::out(destination, first ? "{" : ",{",
                                "\"key\":", bounded::quoted(change.key));
                    if (!change.current_json.empty())
                        output::out(destination,
                                    ",\"current\":", bounded::quoted(change.current_json));
                    if (!change.saved_json.empty())
                        output::out(destination, ",\"saved\":", bounded::quoted(change.saved_json));
                    output::out(destination, "}");
                    first = false;
                }
                output::out(destination, "]}\n");
                return 0;
            }
        } else if (sub == "checkpoint" ? create_config_checkpoint(path, error)
                                       : restore_config_checkpoint(path, args[2], error)) {
            return 0;
        }
        output::err(destination, error, '\n');
        return 1;
    }
    if (sub == "gen") {
        std::string output = config_file().string();
        for (std::size_t i = 2; i + 1 < args.size(); ++i) {
            if (args[i] == "-o" || args[i] == "--output") {
                output = std::string_view(args[i + 1]);
            }
        }
        std::string error;
#if defined(KAGAMI_EMBEDDED)
        if (fs::path(output).lexically_normal() != config_file().lexically_normal()) {
            errno = EINVAL;
            output::err(destination, "Embedded configuration must stay in ", config_file(), '\n');
            return 1;
        }
#endif
        if (!write_default_config(output, error)) {
            output::err(destination, error, "\n");
            return 1;
        }
        return 0;
    }
    if (sub == "merge-json") {
        if (args.size() != 3) {
            output::err(destination, "usage: kagamid config merge-json JSON\n");
            return 1;
        }
        std::string error;
        if (!merge_config_json(config_file().string(), std::string(std::string_view(args[2])),
                               error)) {
            output::err(destination, error, "\n");
            return 1;
        }
        return 0;
    }
    if (sub == "apply") {
        return apply_config_file(destination, arg_or_default(args, 2, config_file().string()));
    }
    if (sub == "policy") {
        if (arg_or_default(args, 2, "") != "set" || args.size() != 7) {
            output::err(destination,
                        "usage: kagamid config policy set <owner> <allow-csv|-> <deny-csv|-> "
                        "<isolated:on|off>\n");
            return 1;
        }
        kasumi::PolicyOwner parsed_owner = kasumi::PolicyOwner::Auto;
        if (!parse_policy_owner(std::string(std::string_view(args[3])), parsed_owner)) {
            output::err(destination, "policy owner must be auto|kernelsu|apatch|manual|disabled\n");
            return 1;
        }
        PolicyConfig policy;
        policy.owner = policy_owner_name(parsed_owner);
        bounded::Array<std::uint32_t> allow_storage;
        bounded::Array<std::uint32_t> deny_storage;
        if (!prepare_uid_csv(args[4], allow_storage, policy.allow_uids) ||
            !prepare_uid_csv(args[5], deny_storage, policy.deny_uids)) {
            output::err(
                destination,
                "policy UID values must be positive decimal integers separated by commas\n");
            return 1;
        }
        const std::string_view isolated = args[6];
        if (isolated != "on" && isolated != "off") {
            output::err(destination, "policy isolated value must be on|off\n");
            return 1;
        }
        policy.use_allow_uids = !policy.allow_uids.empty();
        policy.use_deny_uids = !policy.deny_uids.empty();
        policy.include_isolated_uids = isolated == "on";
        std::string error;
        if (!update_policy_config(config_file().string(), policy, error)) {
            output::err(destination, error, "\n");
            return 1;
        }
        output::out(destination, "{\"ok\":true,\"persisted\":true}\n");
        return 0;
    }
    if (sub == "sync-partitions") {
        PreparedConfig config;
        std::string error;
        if (!read_config_file(config_file().string(), config, error)) {
            output::err(destination, error, '\n');
            return 1;
        }
        const auto snapshot = module_runtime_snapshot();
        if (snapshot.missing.reason != "no_record" || !snapshot.missing.error.empty()) {
            output::err(destination, "module runtime unavailable: ", snapshot.missing.reason, " ",
                        snapshot.missing.error, '\n');
            return 1;
        }
        for (const auto& [id, runtime] : snapshot.modules) {
            if (!runtime.error.empty() || !runtime.error_code.empty()) {
                output::err(destination, "cannot verify module ", id, ": ", runtime.error_code, " ",
                            runtime.error, '\n');
                return 1;
            }
        }
        std::string table;
        std::vector<mount::module_runtime::MountIdentity> mounts;
        const bool here = runtime_mount_here();
        if (!mount::module_runtime::detail::read_namespace_mountinfo(
                here ? "/proc/self" : "/proc/1", table, error) ||
            !mount::module_runtime::parse_mountinfo(table, mounts, error)) {
            output::err(destination, error, '\n');
            return 1;
        }
        mount::PartitionScan scan;
        const fs::path module_root = config.module_dir.empty()
                                         ? modules_dir()
                                         : fs::path(std::string_view(config.module_dir));
        if (!mount::discover_module_partitions(module_root, here ? "/" : "/proc/1/root", snapshot,
                                               mounts, config.partitions, scan, error)) {
            output::err(destination, error, '\n');
            return 1;
        }
        for (const auto& partition : builtin_partitions()) {
            scan.discovered.erase(std::string(partition));
            // An empty configuration uses these built-in mount targets, some
            // of which are directories within system rather than block mounts.
            scan.invalid.erase(std::string(partition));
        }
        if (std::find(args.begin() + 2, args.end(), "--json") != args.end()) {
            output::out(destination, "{\"partitions\":");
            print_string_array(destination, std::vector<std::string>(scan.discovered.begin(),
                                                                     scan.discovered.end()));
            output::out(destination, ",\"invalid\":");
            print_string_array(destination,
                               std::vector<std::string>(scan.invalid.begin(), scan.invalid.end()));
            output::out(destination, "}\n");
        } else if (scan.discovered.empty()) {
            output::out(destination, "No new partitions\n");
        } else {
            for (const auto& partition : scan.discovered) {
                output::out(destination, "Added partition: ", partition, "\n");
            }
        }
        return 0;
    }
    print_usage(destination);
    return 1;
}

int print_update_preview_json(output::Context& destination) {
    namespace preview = kagami::update_preview;
    const auto modules = modules_dir();
    const auto state = preview::snapshot(data_dir(), modules, module_update_root(modules));
    output::out(destination, "{\"schema_version\":1,\"mode\":\"same_module_id_upgrade\",",
                "\"data_directory\":", bounded::quoted(preview::name(state.data)), ",",
                "\"config_state\":", bounded::quoted(preview::name(state.config)), ",",
                "\"config_expected_action\":", bounded::quoted(preview::config_action(state)), ",",
                "\"checkpoint_state\":", bounded::quoted(preview::name(state.checkpoint)), ",",
                "\"legacy_active\":", bounded::quoted(preview::name(state.legacy_active)), ",",
                "\"legacy_staged\":", bounded::quoted(preview::name(state.legacy_staged)), ",",
                "\"legacy_check\":", bounded::quoted(preview::installer_gate(state)), ",",
                "\"module_files\":\"replace_on_install\",\"live_mounts\":\"recheck_after_reboot\",",
                "\"config_contents_validated\":false,\"package_validated\":false}\n");
    return 0;
}

int handle_api(output::Context& destination, Arguments args) {
    const auto sub = arg_or_default(args, 1, "");
    if (sub == "system") {
        return print_system_json(destination);
    }
    if (sub == "storage") {
        return print_storage_json(destination);
    }
    if (sub == "workspace-fixture") {
        std::ifstream marker(data_dir() / "run" / "workspace-fixture-applied");
        std::string boot;
        std::string preset;
        std::string trailing;
        std::string_view value = "off";
        const auto current = runtime_boot_id();
        if (mount::workspace_fixture::valid_boot(current) && (marker >> boot >> preset) &&
            !(marker >> trailing) && boot == current &&
            !mount::workspace_fixture::fixture_bytes(preset).empty()) {
            value = "unverified";
            const auto snapshot = module_runtime_snapshot();
            const auto entry = snapshot.modules.find(std::string(mount::workspace_fixture::id));
            if (entry != snapshot.modules.end() && entry->second.backend == "kasumi" &&
                entry->second.state == "mounted")
                value = preset;
        } else {
            std::ifstream requested(data_dir() / "workspace-fixture");
            if (requested >> preset && !mount::workspace_fixture::fixture_bytes(preset).empty())
                value = "unverified";
        }
        output::out(destination, "{\"published\":", bounded::quoted(value), "}\n");
        return 0;
    }
    if (sub == "hosts-mount") {
        const auto snapshot = module_runtime_snapshot();
        const auto entry = snapshot.modules.find("kagami_mount_lab");
        const auto& observed = entry == snapshot.modules.end() ? snapshot.missing : entry->second;
        if (observed.state == "mounted" &&
            (observed.backend == "kasumi" || observed.backend == "overlay" ||
             observed.backend == "magic")) {
            output::out(destination, observed.backend, '\n');
        } else if (observed.state == "unmounted" || observed.reason == "no_record") {
            output::out(destination, "not_mounted\n");
        } else {
            output::out(destination, "unverified\n");
        }
        return 0;
    }
    if (sub == "lkm") {
#if defined(KAGAMI_EMBEDDED)
        output::out(destination,
                    "{\"builtin\":true,\"available\":", (kasumi::is_available() ? "true" : "false"),
                    ",\"external_management\":false}\n");
        return 0;
#else
        const auto version = kasumi::version_info();
        const bool loaded = lkm::is_loaded();
        const bool builtin = version.status == kasumi::Status::Available && !loaded;
        output::out(destination, "{\"loaded\":", (loaded ? "true" : "false"),
                    ",\"builtin\":", (builtin ? "true" : "false"),
                    ",\"autoload\":", (lkm::get_autoload() ? "true" : "false"),
                    ",\"kmi_override\":", bounded::quoted(lkm::get_kmi_override()),
                    ",\"detected_kmi\":", bounded::quoted(lkm::current_kmi()),
                    ",\"asset\":", bounded::quoted(lkm::find_asset()),
                    ",\"last_error\":", bounded::quoted(lkm::last_error()), ",\"unload\":");
        print_lkm_unload_status_json(destination);
        output::out(destination, "}\n");
        return 0;
#endif
    }
    if (sub == "kasumi") {
        return print_kasumi_snapshot_json(destination);
    }
    if (sub == "features") {
        const auto version = kasumi::version_info();
        return print_features_json(
            destination, version.status == kasumi::Status::Available ? kasumi::features() : 0);
    }
    if (sub == "feature-diagnostics") {
        return print_feature_diagnostics_json(destination);
    }
    if (sub == "hooks") {
        if (!kasumi::is_available()) {
            output::err(destination, "Kasumi Next not available.\n");
            return 1;
        }
        output::out(destination, kasumi::hooks(), "\n");
        return 0;
    }
    if (sub == "policy") {
        return print_policy_json(destination);
    }
    if (sub == "policy-check") {
        const auto raw = arg_or_default(args, 2, "");
        unsigned long parsed = 0;
        if (args.size() != 3 || raw.empty() ||
            raw.find_first_not_of("0123456789") != std::string::npos ||
            !parse_unsigned(raw, parsed) || parsed == 0 || parsed > 2147483647UL) {
            output::err(destination, "UID must be a whole number from 1 to 2147483647.\n");
            return 2;
        }
        return print_policy_uid_check_json(destination, static_cast<std::uint32_t>(parsed));
    }
    if (sub == "backends") {
        print_backend_statuses_json(destination);
        output::out(destination, "\n");
        return 0;
    }
    if (sub == "meta") {
        return print_meta_json(destination);
    }
    if (sub == "update-preview" && args.size() == 2) {
        return print_update_preview_json(destination);
    }
    print_usage(destination);
    return 1;
}

bool save_bypass(const std::string& key, bool enabled, const char* file) {
    int error = 0;
    if (mount::update_module_mode(key, enabled ? "on" : "auto", error, file))
        return true;
    errno = error;
    return false;
}

// Report the same backend selection as the ordinary mount planner, without
// entering any namespace, changing settings, or inspecting the Kasumi engine.
int preview_module_backends(output::Context& destination, const std::string& id) {
    if (id.size() > NAME_MAX || !valid_module_id(id) || id == "." || id == "..") {
        output::err(destination, "invalid module ID\n");
        return 1;
    }

    const auto emit = [&](std::string_view mode, mount::BackendPreview item) {
        output::out(destination, bounded::quoted(mode),
                    ":{\"backend\":", bounded::quoted(item.backend),
                    ",\"reason\":", bounded::quoted(item.reason), '}');
    };
    const auto emit_previews = [&](const auto& lookup) {
        output::out(destination, '{');
        for (std::size_t i = 0; i < mount::preview_modes.size(); ++i) {
            if (i != 0) {
                output::out(destination, ',');
            }
            emit(mount::preview_modes[i], lookup(i));
        }
        output::out(destination, "}\n");
        return 0;
    };
    const auto unavailable = [&](std::string_view backend, std::string_view reason) {
        return emit_previews([&](std::size_t) { return mount::BackendPreview{backend, reason}; });
    };

    PreparedConfig config;
    std::string config_error;
    if (!read_config_file(config_file().string(), config, config_error)) {
        return unavailable("unknown", "config_unavailable");
    }
    if (mount::recovery_mounting_disabled()) {
        return unavailable("none", "recovery_paused");
    }
    const std::string_view global(config.mount_backend);
    if (!global.empty() && !mount::supported_preview_mode(global)) {
        return unavailable("unknown", "outside_scope");
    }
    const fs::path root =
        config.module_dir.empty() ? modules_dir() : fs::path(std::string_view(config.module_dir));
    int staged_error = 0;
    if (has_staged_module(module_update_root(root), id, staged_error)) {
        return unavailable("unknown", "pending_update");
    }
    if (staged_error) {
        return unavailable("unknown", "metadata_unavailable");
    }
    const auto path = root / id;
    struct stat module_directory{};
    if (lstat(path.c_str(), &module_directory) != 0 || !S_ISDIR(module_directory.st_mode)) {
        return unavailable("unknown", "metadata_unavailable");
    }
    // The availability probe is shared for all four alternatives. If the
    // kernel capability list cannot be opened, don't report a fallback as certain.
    mount::BackendAvailability observed;
    if (config.overlayfs_enabled && global != "none" &&
        !(global == "magic" && config.magic_mount_enabled)) {
        std::ifstream filesystems("/proc/filesystems");
        std::string line;
        bool supports_overlay = false;
        while (std::getline(filesystems, line)) {
            const auto last_space = line.find_last_of(" \t");
            if (line.substr(last_space == std::string::npos ? 0 : last_space + 1) == "overlay") {
                supports_overlay = true;
            }
        }
        if (!filesystems.eof()) {
            return unavailable("unknown", "capability_unavailable");
        }
        observed.overlay = supports_overlay;
    }
    std::array<mount::BackendPlan, mount::preview_modes.size()> plans{};
    bool inspect_root_files = false;
    for (std::size_t i = 0; i < plans.size(); ++i) {
        plans[i] = mount::prepare_backend_plan(config, mount::preview_modes[i], observed, false);
        inspect_root_files = inspect_root_files || plans[i].inspect_root_files;
    }
    mount::ModuleScanner scanner;
    mount::ModuleFacts facts;
    mount::ModuleProperties ignored;
    int scan_error = 0;
    if (!scanner.prepare_scan(config, false) ||
        !scanner.observe(path.c_str(), facts, ignored, scan_error, inspect_root_files, false)) {
        return unavailable("unknown", "metadata_unavailable");
    }
    return emit_previews([&](std::size_t i) {
        return mount::explain_backend_selected(plans[i], facts, mount::preview_modes[i], global);
    });
}

int handle_module(output::Context& destination, Arguments args) {
    const auto sub = arg_or_default(args, 1, "");
    if (sub == "preview-backends") {
        if (args.size() != 3) {
            output::err(destination, "usage: kagamid module preview-backends <id>\n");
            return 1;
        }
        return preview_module_backends(destination, arg_or_default(args, 2, ""));
    }
    if (sub == "list") {
        const bool include_inactive =
            std::find(args.begin() + 2, args.end(), "--include-inactive") != args.end();
        int settings_error = 0;
        const auto modes = mount::load_module_modes(settings_error);
        if (settings_error) {
            output::err(destination, "cannot read module modes: ", std::strerror(settings_error),
                        '\n');
            return 1;
        }
        const auto rule_map = mount::load_module_rules(settings_error);
        if (settings_error) {
            output::err(destination, "cannot read module rules: ", std::strerror(settings_error),
                        '\n');
            return 1;
        }
        const auto bypasses = mount::load_module_modes(settings_error, "module_bypass.json");
        if (settings_error) {
            output::err(destination, "failed to read module bypass settings\n");
            return 1;
        }
        const auto replayable = mount::kasumi::replayable_module_ids();
        const bool mounting_disabled = mount::recovery_mounting_disabled();
        const auto cfg = current_config();
        const fs::path module_root =
            cfg.module_dir.empty() ? modules_dir() : fs::path(std::string_view(cfg.module_dir));
        const fs::path update_root =
            include_inactive ? module_update_root(module_root) : fs::path{};
        const auto snapshot = module_runtime_snapshot();
        std::optional<mount::module_runtime::ExternalMounts> external;
        mount::ModuleInventory candidates;
        int inventory_error = 0;
        if (!candidates.read_inventory(
                module_root.c_str(), update_root.empty() ? nullptr : update_root.c_str(),
                include_inactive ? snapshot.modules.size() : 0, inventory_error)) {
            errno = inventory_error;
            output::err(destination,
                        "failed to read module directory: ", std::strerror(inventory_error), '\n');
            return 1;
        }
        if (include_inactive) {
            for (const auto& [id, runtime] : snapshot.modules) {
                if (runtime.has_contributions && valid_module_id(id) &&
                    !candidates.append_runtime(id)) {
                    errno = ENOBUFS;
                    output::err(destination, "module inventory exceeds prepared capacity\n");
                    return 1;
                }
            }
        }
        candidates.sort();
        for (const auto& id : replayable)
            candidates.mark_kasumi(id);
        output::out(destination, "{\"modules\":[");
        mount::BackendAvailability availability;
        mount::ModuleScanner scanner;
        if (candidates.begin() != candidates.end() && !scanner.prepare_scan(cfg)) {
            errno = ENOMEM;
            output::err(destination, "cannot prepare module inventory storage\n");
            return 1;
        }
        const posix::Fd hot_markers(
            open((data_dir() / "run" / "hot_unmounted").c_str(), O_PATH | O_DIRECTORY | O_CLOEXEC));
        char module_path_bytes[PATH_MAX];
        bounded::Writer module_path(module_path_bytes, sizeof(module_path_bytes));
        bool first = true;
        for (const auto& candidate : candidates) {
            const std::string_view id = candidate.id;
            const auto mode = modes.find(id);
            const auto plan = candidate.kasumi_boot
                                  ? mount::BackendPlan{"kasumi", "kasumi", false}
                                  : mount::prepare_backend_plan(cfg, mode, availability, false);
            const auto recorded = snapshot.modules.find(id);
            const bool has_runtime = recorded != snapshot.modules.end();
            const bool retain_runtime =
                include_inactive && has_runtime && recorded->second.has_contributions;
            mount::ModuleFacts live;
            mount::ModuleFacts staged;
            mount::ModuleProperties props;
            int scan_error = 0;
            const auto observe = [&](const fs::path& root, mount::ModuleFacts& facts,
                                     bool inspect_root_files) {
                module_path.reset();
                if (!module_path.write(root.native(), root.native().back() == '/' ? "" : "/", id,
                                       '\0')) {
                    scan_error = ENAMETOOLONG;
                    return false;
                }
                return scanner.observe(module_path_bytes, facts, props, scan_error,
                                       inspect_root_files, false);
            };
            const bool inspect_live = !candidate.kasumi_boot && plan.inspect_root_files;
            bool has_update = candidate.staged && has_staged_module(update_root, id, scan_error);
            bool scanned = !scan_error && observe(module_root, live, inspect_live);
            if (scanned && has_update) {
                scanned = observe(update_root, staged, false);
                if (scanned && !staged.has_prop) {
                    // The installer may have promoted the staged tree during this listing.
                    has_update = false;
                    scanned = observe(module_root, live, inspect_live);
                }
            }
            if (!scanned) {
                errno = scan_error;
                output::err(destination, "failed to inspect module ", id, ": ",
                            std::strerror(scan_error), '\n');
                return 1;
            }
            // fstatat initializes every field consumed, and failure never reads it.
            // NOLINTNEXTLINE(cppcoreguidelines-pro-type-member-init)
            struct stat marker;
            const bool inactive =
                live.inactive() ||
                (hot_markers.get() >= 0 &&
                 fstatat(hot_markers.get(), candidate.id.c_str(), &marker, 0) == 0);
            const auto& facts = has_update ? staged : live;
            const bool mountable =
                facts.has_prop && (facts.visible_content || facts.native_payload) &&
                !(has_update && (live.removed || staged.removed || staged.skip_mount));
            if ((!include_inactive && inactive) || (!mountable && !retain_runtime))
                continue;
            if (!scanner.observed_properties(props, scan_error)) {
                errno = scan_error;
                output::err(destination,
                            "failed to read module properties: ", std::strerror(scan_error), '\n');
                return 1;
            }
            const auto module_rules = rule_map.find(id);
            std::string_view strategy = "none";
            if (!mounting_disabled) {
                strategy = candidate.kasumi_boot ? "kasumi" : plan.select(live);
                if (has_update && retain_runtime && !recorded->second.backend.empty())
                    strategy = recorded->second.backend;
                else if (has_update && (inactive || !live.has_prop))
                    strategy = "none";
            }
            if (!first) {
                output::out(destination, ',');
            }
            first = false;
            const auto* disabled_field =
                live.disabled ? ",\"disabled\":true" : ",\"disabled\":false";
            output::out(destination, "{\"id\":", bounded::quoted(id), ",\"name\":",
                        bounded::quoted(props.has_name ? props.name : std::string_view(id)),
                        ",\"version\":", bounded::quoted(props.version),
                        ",\"author\":", bounded::quoted(props.author),
                        ",\"description\":", bounded::quoted(props.description),
                        ",\"mode\":", bounded::quoted(mode),
                        ",\"bypass\":", (bypasses.find(id) == "on") ? "true" : "false",
                        ",\"skip_mount\":", live.skip_mount ? "true" : "false",
                        live.has_prop ? disabled_field : "",
                        ",\"native_only\":", facts.native_only() ? "true" : "false",
                        has_update ? ",\"pending\":true" : "",
                        ",\"strategy\":", bounded::quoted(strategy), ",\"runtime\":");
            const auto& summary = has_runtime ? recorded->second : snapshot.missing;
            output::out(destination, "{");
            if (summary.backend == "native" && summary.reason == "managed_by_root_provider") {
                if (!external)
                    external = mount::module_runtime::observe_external_mounts(module_root.string());
                const auto found = external->targets.find(id);
                if (found != external->targets.end()) {
                    output::out(destination, "\"external_mounts\":{\"namespace_id\":",
                                bounded::json_quoted(external->namespace_id), ",\"targets\":[");
                    bool first_target = true;
                    for (const auto& target : found->second) {
                        if (!first_target)
                            output::out(destination, ',');
                        first_target = false;
                        output::out(destination, bounded::json_quoted(target));
                    }
                    output::out(destination, "]},");
                }
            }
            output::out(destination, "\"backend\":");
            if (summary.backend.empty())
                output::out(destination, "null");
            else
                output::out(destination, bounded::json_quoted(summary.backend));
            output::out(destination, ",\"error\":");
            if (summary.error.empty() && summary.error_code.empty())
                output::out(destination, "null");
            else
                output::out(destination, "{\"code\":", bounded::json_quoted(summary.error_code),
                            ",\"message\":", bounded::json_quoted(summary.error), '}');
            output::out(destination, ",\"reason\":");
            if (summary.reason.empty())
                output::out(destination, "null");
            else
                output::out(destination, bounded::json_quoted(summary.reason));
            output::out(
                destination, ",\"state\":", bounded::json_quoted(summary.state), '}', ",\"path\":",
                bounded::quoted(module_path.view().substr(0, module_path.view().size() - 1)),
                ",\"rules\":[");
            if (!module_rules.empty()) {
                for (std::size_t i = 0; i < module_rules.size(); ++i) {
                    if (i > 0) {
                        output::out(destination, ',');
                    }
                    output::out(destination, "{\"path\":", bounded::quoted(module_rules[i].path),
                                ",\"mode\":", bounded::quoted(module_rules[i].mode),
                                ",\"bypass\":", module_rules[i].bypass ? "true}" : "false}");
                }
            }
            output::out(destination, "]}");
        }
        output::out(destination, "]}\n");
        return 0;
    }
    if (sub == "apply") {
        const std::string id = arg_or_default(args, 2, "");
        if (args.size() != 3 || !valid_module_id(id) || id == "." || id == "..") {
            output::err(destination, "usage: kagamid module apply <id>\n");
            return 1;
        }
        PreparedConfig cfg;
        std::string error;
        if (!read_config_file(config_file().string(), cfg, error)) {
            output::err(destination, "failed to read configuration: ", error, '\n');
            return 1;
        }
        const fs::path root =
            cfg.module_dir.empty() ? modules_dir() : fs::path(std::string_view(cfg.module_dir));
        int staged_error = 0;
        if (has_staged_module(module_update_root(root), id, staged_error)) {
            output::out(destination, "{\"applied\":false}\n");
            return 0;
        }
        if (staged_error) {
            errno = staged_error;
            output::err(destination,
                        "failed to inspect staged module: ", std::strerror(staged_error), '\n');
            return 1;
        }
        std::error_code directory_error;
        if (!fs::is_directory(root, directory_error)) {
            output::err(destination, "module directory is unavailable: ", root.string(), '\n');
            return 1;
        }
        const auto replayable = mount::kasumi::replayable_module_ids();
        int enumeration_error = 0;
        const auto modules = mount::enumerate_mountable_modules(cfg, enumeration_error);
        if (enumeration_error) {
            output::err(destination,
                        "module enumeration failed: ", std::strerror(enumeration_error), '\n');
            return 1;
        }
        const bool applicable =
            cfg.kasumi_enabled &&
            std::find(replayable.begin(), replayable.end(), id) != replayable.end() &&
            std::any_of(modules.begin(), modules.end(),
                        [&](const auto& module) { return module.id == id; });
        if (applicable && !mount::refresh_kasumi_modules(cfg)) {
            output::err(destination,
                        "settings saved, but failed to refresh Kasumi Next mappings\n");
            return 1;
        }
        output::out(destination, "{\"applied\":", applicable ? "true" : "false", "}\n");
        return 0;
    }
    if (sub == "set-bypass") {
        const std::string id = arg_or_default(args, 2, "");
        const std::string value = arg_or_default(args, 3, "");
        if (!valid_module_id(id) || args.size() != 4 || (value != "on" && value != "off"))
            return 1;
        if (value == "on" && !kasumi::rule_flags_supported(KSM_RULE_BYPASS_POLICY)) {
            output::err(destination, "bypass requires a kernel with rule_bypass support\n");
            return 1;
        }
        if (!save_bypass(id, value == "on", "module_bypass.json"))
            return 1;
        return 0;
    }
    if (sub == "set-mode" || sub == "set-mode-if") {
        const bool conditional = sub == "set-mode-if";
        const std::string id = arg_or_default(args, 2, "");
        const std::string mode = arg_or_default(args, 3, "");
        const std::string expected = conditional ? arg_or_default(args, 4, "") : "";
        if (conditional && (args.size() != 5 || !mount::supported_preview_mode(mode) ||
                            (!mount::supported_preview_mode(expected) && expected != "kasumi"))) {
            output::err(destination,
                        "usage: kagamid module set-mode-if <id> <mode> <previous-mode>\n");
            return 1;
        }
        if (!valid_module_id(id) || (mode != "auto" && mode != "kasumi" && mode != "overlay" &&
                                     mode != "magic" && mode != "none")) {
            output::err(destination,
                        "usage: kagamid module set-mode <id> auto|kasumi|overlay|magic|none\n");
            return 1;
        }
        int settings_error = 0;
        if (!mount::update_module_mode(id, mode, settings_error, "module_mode.json", expected)) {
            errno = settings_error;
            output::err(
                destination,
                settings_error == EAGAIN && conditional
                    ? "Module mode changed or is being edited. Refresh and review before saving.\n"
                    : "failed to save module modes\n");
            return 1;
        }
        return 0;
    }
    if (sub == "add-rule") {
        const std::string id = arg_or_default(args, 2, "");
        const std::string path = arg_or_default(args, 3, "");
        const std::string mode = arg_or_default(args, 4, "");
        const bool bypass = args.size() == 6 && args[5] == "--bypass";
        if ((args.size() != 5 && !bypass) ||
            (bypass && !kasumi::rule_flags_supported(KSM_RULE_BYPASS_POLICY))) {
            output::err(destination, "bypass requires a kernel with rule_bypass support\n");
            return 1;
        }
        if (!valid_module_id(id) || path.empty() || path.front() != '/' ||
            !valid_module_mode(mode)) {
            output::err(destination, "usage: kagamid module add-rule <id> <absolute-path> "
                                     "kasumi|overlay|magic|none|hide [--bypass]\n");
            return 1;
        }
        int settings_error = 0;
        if (!mount::update_module_rule(id, path, mode, false, settings_error, bypass)) {
            errno = settings_error;
            output::err(destination, "failed to save module rules\n");
            return 1;
        }
        return 0;
    }
    if (sub == "remove-rule") {
        const std::string id = arg_or_default(args, 2, "");
        const std::string path = arg_or_default(args, 3, "");
        if (!valid_module_id(id) || path.empty() || path.front() != '/') {
            output::err(destination, "usage: kagamid module remove-rule <id> <absolute-path>\n");
            return 1;
        }
        int settings_error = 0;
        if (!mount::update_module_rule(id, path, {}, true, settings_error)) {
            errno = settings_error;
            output::err(destination, "failed to save module rules\n");
            return 1;
        }
        return 0;
    }
    if (sub == "hot-mount" || sub == "hot-unmount" || sub == "add" || sub == "delete") {
        const std::string id = arg_or_default(args, 2, "");
        if (!valid_module_id(id)) {
            output::err(destination, "usage: kagamid module ", sub, " <id>\n");
            return 1;
        }
        const auto cfg = current_config();
        const fs::path module_root =
            cfg.module_dir.empty() ? modules_dir() : fs::path(std::string_view(cfg.module_dir));
        const fs::path module_path = module_root / id;
        std::error_code module_error;
        if (!fs::is_directory(module_path, module_error) ||
            !fs::exists(module_path / "module.prop", module_error)) {
            output::err(destination, "module not found: ", id, "\n");
            return 1;
        }
        const auto replayable = mount::kasumi::replayable_module_ids();
        if (std::find(replayable.begin(), replayable.end(), id) == replayable.end()) {
            output::err(
                destination,
                "module was not assigned to Kasumi Next this boot; reboot to change its backend\n");
            return 1;
        }
        const fs::path marker = data_dir() / "run" / "hot_unmounted" / id;
        std::error_code ec;
        const bool unmounting = sub == "hot-unmount" || sub == "delete";
        const bool existed = fs::exists(marker, ec);
        fs::create_directories(marker.parent_path(), ec);
        if (ec) {
            output::err(destination, "failed to prepare hot-mount state: ", ec.message(), "\n");
            return 1;
        }
        if (unmounting) {
            std::ofstream(marker, std::ios::trunc).put('\n');
        } else {
            fs::remove(marker, ec);
        }
        if (!mount::refresh_kasumi_modules(cfg)) {
            if (unmounting && !existed) {
                fs::remove(marker, ec);
            } else if (!unmounting && existed) {
                std::ofstream(marker, std::ios::trunc).put('\n');
            }
            output::err(destination, "failed to refresh Kasumi Next mappings\n");
            return 1;
        }
        output::out(destination, "{\"ok\":true,\"module\":", bounded::quoted(id),
                    ",\"action\":", bounded::quoted(sub), "}\n");
        return 0;
    }
    if (sub == "check-conflicts") {
        const auto deadline = std::chrono::steady_clock::now() + mount::conflict_preview_timeout;
        const auto timed_out = [&] {
            output::err(destination, "Conflict scan timed out after 10 seconds\n");
            return 124;
        };
        PreparedConfig cfg;
        std::string config_error;
        if (!read_config_file(config_file().string(), cfg, config_error)) {
            output::err(destination, "cannot read conflict preview configuration: ", config_error,
                        '\n');
            return 1;
        }
        const fs::path source_root =
            cfg.module_dir.empty() ? modules_dir() : fs::path(std::string_view(cfg.module_dir));
        std::error_code source_error;
        if (!fs::is_directory(source_root, source_error)) {
            output::err(destination, "module conflict source unavailable: ",
                        source_error ? source_error.message() : "not a directory", '\n');
            return 1;
        }
        int enumeration_error = 0;
        const auto modules = mount::enumerate_mountable_modules(cfg, enumeration_error, deadline);
        if (enumeration_error == ETIMEDOUT) {
            return timed_out();
        }
        if (enumeration_error) {
            output::err(destination,
                        "module enumeration failed: ", std::strerror(enumeration_error), '\n');
            return 1;
        }
        const Arguments parts =
            cfg.partitions.empty() ? mount::fsutil::managed_partitions() : cfg.partitions;
#if defined(KAGAMI_RUST_CONFLICT_SCAN)
        std::vector<mount::RustConflictRoot> rust_roots;
        rust_roots.reserve(modules.size());
        for (const auto& module : modules) {
            rust_roots.push_back(
                {mount::conflict_bytes(module.id), mount::conflict_bytes(module.path.native())});
        }
        std::vector<mount::RustConflictBytes> rust_parts;
        rust_parts.reserve(parts.size());
        for (const auto& part : parts) {
            rust_parts.push_back(mount::conflict_bytes(std::string_view(part)));
        }
        const auto remaining = std::chrono::duration_cast<std::chrono::milliseconds>(
                                   deadline - std::chrono::steady_clock::now())
                                   .count();
        if (remaining <= 0) {
            return timed_out();
        }
        const int result = mount::kagami_report_file_conflicts(
            rust_roots.data(), rust_roots.size(), rust_parts.data(), rust_parts.size(),
            static_cast<std::uint64_t>(remaining),
            [](void* context, const char* bytes, std::size_t len) {
                auto& dest = *static_cast<output::Context*>(context);
                output::out(dest, std::string_view(bytes, len));
            },
            &destination);
        if (result == 124) {
            return timed_out();
        }
        if (result) {
            output::err(destination, "module conflict scan failed or exceeded its bounds\n");
        }
        return result;
#else
        mount::ConflictOwners owners;
        for (const auto& module : modules) {
            for (const auto& part : parts) {
                if (std::chrono::steady_clock::now() >= deadline) {
                    return timed_out();
                }
                const fs::path root = module.path / std::string_view(part);
                std::error_code ec;
                const auto root_type = fs::symlink_status(root, ec).type();
                if (ec == std::errc::no_such_file_or_directory) {
                    continue;
                }
                if (!ec && root_type == fs::file_type::directory) {
                    auto it = fs::recursive_directory_iterator(root, ec);
                    const auto end = fs::recursive_directory_iterator();
                    for (; it != end && !ec; it.increment(ec)) {
                        if (std::chrono::steady_clock::now() >= deadline) {
                            return timed_out();
                        }
                        const auto type = it->symlink_status(ec).type();
                        if (ec) {
                            break;
                        }
                        if (type == fs::file_type::regular || type == fs::file_type::symlink) {
                            owners[(fs::path("/") / std::string_view(part) /
                                    it->path().lexically_relative(root))
                                       .string()]
                                .push_back(module.id);
                        }
                    }
                } else if (!ec && root_type != fs::file_type::not_found) {
                    ec = std::make_error_code(std::errc::not_a_directory);
                }
                if (ec) {
                    output::err(destination, "module conflict scan failed: ", ec.message(), '\n');
                    return 1;
                }
            }
        }
        mount::normalize_conflict_owners(owners);
        const auto ancestors = mount::file_ancestor_conflicts(owners);
        if (std::chrono::steady_clock::now() >= deadline) {
            return timed_out();
        }
        output::out(destination, "[");
        bool first = true;
        const auto begin_row = [&](std::string_view path, const std::vector<std::string>& ids) {
            if (!first) {
                output::out(destination, ",");
            }
            first = false;
            output::out(destination, "{\"file\":", bounded::quoted(path), ",\"modules\":");
            print_string_array(destination, ids);
        };
        for (const auto& [path, ids] : owners) {
            if (ids.size() > 1) {
                begin_row(path, ids);
                output::out(destination, "}");
            }
        }
        for (const auto& [path, children] : ancestors) {
            begin_row(path, owners.at(path));
            output::out(destination, ",\"descendants\":[");
            bool first_child = true;
            for (const auto& child : children) {
                if (!first_child) {
                    output::out(destination, ",");
                }
                first_child = false;
                output::out(destination, "{\"file\":", bounded::quoted(child), ",\"modules\":");
                print_string_array(destination, owners.at(child));
                output::out(destination, "}");
            }
            output::out(destination, "]}");
        }
        output::out(destination, "]\n");
        return 0;
#endif
    }
    if (sub == "mount-all") {
        // Pass the stage per request because an existing daemon may predate late-load.
        const bool late_load = args.size() == 3 && args[2] == "--late-load";
        if (system_boot_completed() && !runtime_mount_here() && !late_load) {
            output::err(destination,
                        "refusing module mount-all: mounting requires boot or --late-load\n");
            return 1;
        }
        PreparedConfig config;
        std::string cfg_err;
        read_config_file(config_file().string(), config, cfg_err);  // defaults on error
        const auto report = mount::mount_all_enabled(config);
        output::out(destination, "{", "\"ok\":", (report.ok ? "true" : "false"), ",",
                    "\"backend\":", bounded::quoted(report.backend), ",",
                    "\"modules\":", report.modules, ",", "\"mounts\":", report.mounts, ",",
                    "\"detail\":", bounded::quoted(report.detail), "}\n");
        return report.ok ? 0 : 1;
    }
    if (sub == "normalize") {
        const std::string path = arg_or_default(args, 2, "");
        if (path.empty()) {
            output::err(destination, "usage: kagamid module normalize <module_path>\n");
            return 1;
        }
        const bool ok = mount::magic::normalize_module(path);
        output::out(destination, "{\"ok\":", (ok ? "true" : "false"),
                    ",\"module\":", bounded::quoted(path), "}\n");
        return ok ? 0 : 1;
    }
    if (sub == "unmount") {
        // Tear down Kagami's own mounts (source-gated; never touches real partitions).
        PreparedConfig config;
        std::string cfg_err;
        read_config_file(config_file().string(), config, cfg_err);  // defaults on error
        const bool ok = mount::unmount_all(config);
        output::out(destination, "{\"ok\":", (ok ? "true" : "false"), "}\n");
        return ok ? 0 : 1;
    }
    print_usage(destination);
    return 1;
}

int handle_kasumi(output::Context& destination, Arguments args) {
    const auto sub = arg_or_default(args, 1, "");
    if (sub == "conflicts") {
        kasumi_conflicts_arg snapshot{};
        if (!kasumi::get_conflicts(snapshot)) {
            output::err(destination, "cannot read Kasumi Next conflicts: ", std::strerror(errno),
                        '\n');
            return 1;
        }
        output::out(destination, "{\"events\":[");
        for (__u32 i = 0; i < snapshot.count; ++i) {
            const auto& event = snapshot.events[i];
            output::out(destination, i ? "," : "", "{\"sequence\":\"", event.sequence,
                        "\",\"kind\":", event.kind, ",\"target\":", bounded::quoted(event.target),
                        "}");
        }
        output::out(destination, "]}\n");
        return 0;
    }
    if (sub == "ack-conflicts") {
        const auto value = arg_or_default(args, 2, "");
        std::uint64_t sequence = 0;
        const auto result = std::from_chars(value.data(), value.data() + value.size(), sequence);
        if (args.size() != 3 || value.empty() || result.ec != std::errc{} ||
            result.ptr != value.data() + value.size()) {
            errno = EINVAL;
            output::err(destination, "usage: kagamid kasumi ack-conflicts SEQUENCE\n");
            return 1;
        }
        if (!kasumi::acknowledge_conflicts(sequence)) {
            output::err(destination,
                        "cannot acknowledge Kasumi Next conflicts: ", std::strerror(errno), '\n');
            return 1;
        }
        return 0;
    }
    if (sub == "version") {
        return print_kasumi_version_json(destination);
    }
    if (sub == "list") {
        return print_kasumi_rules_json(destination);
    }
    if (sub == "features") {
        const auto version = kasumi::version_info();
        return print_features_json(
            destination, version.status == kasumi::Status::Available ? kasumi::features() : 0);
    }
    if (sub == "maps") {
        const std::string op = arg_or_default(args, 2, "");
        if (op == "clear") {
            if (!kasumi::clear_maps_rules()) {
                output::err(destination, "failed to clear Kasumi Next maps rules\n");
                return 1;
            }
            return 0;
        }
        if (op == "add") {
            if (args.size() < 8) {
                output::err(destination,
                            "usage: kagamid kasumi maps add <target-ino> <target-dev> <spoof-ino> "
                            "<spoof-dev> <spoof-path>\n");
                return 1;
            }
            unsigned long target_ino = 0;
            unsigned long target_dev = 0;
            unsigned long spoof_ino = 0;
            unsigned long spoof_dev = 0;
            if (!parse_unsigned_long(std::string(std::string_view(args[3])), target_ino) ||
                !parse_unsigned_long(std::string(std::string_view(args[4])), target_dev) ||
                !parse_unsigned_long(std::string(std::string_view(args[5])), spoof_ino) ||
                !parse_unsigned_long(std::string(std::string_view(args[6])), spoof_dev)) {
                output::err(destination, "Kasumi Next maps values must be unsigned integers\n");
                return 1;
            }
            if (!kasumi::add_maps_rule(target_ino, target_dev, spoof_ino, spoof_dev,
                                       std::string(std::string_view(args[7])))) {
                output::err(destination, "failed to add Kasumi Next maps rule\n");
                return 1;
            }
            return 0;
        }
        output::err(destination, "usage: kagamid kasumi maps clear|add ...\n");
        return 1;
    }
    if (sub == "policy") {
        const auto op = arg_or_default(args, 2, "show");
        if (op == "show" || op == "state") {
            return print_policy_json(destination);
        }
        if (op == "owner" || op == "set") {
            kasumi::PolicyOwner owner = kasumi::PolicyOwner::Auto;
            if (!parse_policy_owner(arg_or_default(args, 3, ""), owner)) {
                output::err(destination,
                            "policy owner must be auto|kernelsu|apatch|manual|disabled\n");
                return 1;
            }
            const auto current = kasumi::policy_snapshot();
            if (!current.state.ok) {
                output::err(destination, "failed to read current Kasumi Next policy\n");
                return 1;
            }
            const std::uint32_t flags = parse_policy_flags(args, 4, current.state.flags);
            const auto allow_uids = (flags & KSM_POLICY_FLAG_USE_ALLOW_UIDS)
                                        ? current.allow_uids
                                        : std::vector<std::uint32_t>{};
            const auto deny_uids = (flags & KSM_POLICY_FLAG_USE_DENY_UIDS)
                                       ? current.deny_uids
                                       : std::vector<std::uint32_t>{};
            return mutate_policy_preserving_enabled(
                       destination, current.state, "set Kasumi Next policy owner",
                       [&]() {
                           return kasumi::replace_policy(owner, flags,
                                                         {allow_uids.data(), allow_uids.size()},
                                                         {deny_uids.data(), deny_uids.size()});
                       })
                       ? 0
                       : 1;
        }
        if (op == "allow" || op == "deny") {
            std::vector<std::uint32_t> uids;
            if (!parse_uid_values(args, 3, uids)) {
                output::err(destination, "policy ", op, " requires numeric uid values\n");
                return 1;
            }
            auto current = kasumi::policy_snapshot();
            if (!current.state.ok) {
                output::err(destination, "failed to read current Kasumi Next policy\n");
                return 1;
            }
            if (op == "allow") {
                current.state.flags |= KSM_POLICY_FLAG_USE_ALLOW_UIDS;
                current.allow_uids = std::move(uids);
            } else {
                current.state.flags |= KSM_POLICY_FLAG_USE_DENY_UIDS;
                current.deny_uids = std::move(uids);
            }
            return mutate_policy_preserving_enabled(
                       destination, current.state, "set Kasumi Next policy " + op + " uid list",
                       [&]() {
                           return kasumi::replace_policy(
                               current.state.owner, current.state.flags,
                               {current.allow_uids.data(), current.allow_uids.size()},
                               {current.deny_uids.data(), current.deny_uids.size()});
                       })
                       ? 0
                       : 1;
        }
        if (op == "clear") {
            kasumi::PolicyUidList list = kasumi::PolicyUidList::All;
            if (!parse_policy_uid_list(arg_or_default(args, 3, "all"), list)) {
                output::err(destination, "policy clear target must be allow|deny|all\n");
                return 1;
            }
            auto current = kasumi::policy_snapshot();
            if (!current.state.ok) {
                output::err(destination, "failed to read current Kasumi Next policy\n");
                return 1;
            }
            if (list == kasumi::PolicyUidList::Allow || list == kasumi::PolicyUidList::All) {
                current.state.flags &= ~KSM_POLICY_FLAG_INCLUDE_ISOLATED_UIDS;
                if (current.state.owner != kasumi::PolicyOwner::Manual) {
                    current.state.flags &= ~KSM_POLICY_FLAG_USE_ALLOW_UIDS;
                }
                current.allow_uids.clear();
            }
            if (list == kasumi::PolicyUidList::Deny || list == kasumi::PolicyUidList::All) {
                current.state.flags &= ~KSM_POLICY_FLAG_USE_DENY_UIDS;
                current.deny_uids.clear();
            }
            return mutate_policy_preserving_enabled(
                       destination, current.state,
                       "clear Kasumi Next policy " + policy_uid_list_name(list) + " uid list",
                       [&]() {
                           return kasumi::replace_policy(
                               current.state.owner, current.state.flags,
                               {current.allow_uids.data(), current.allow_uids.size()},
                               {current.deny_uids.data(), current.deny_uids.size()});
                       })
                       ? 0
                       : 1;
        }
        if (op == "apply") {
            return apply_config_file(destination, arg_or_default(args, 3, config_file().string()));
        }
        if (op == "reset") {
            const auto current = kasumi::policy_snapshot();
            if (!current.state.ok) {
                output::err(destination, "failed to read current Kasumi Next policy\n");
                return 1;
            }
            return mutate_policy_preserving_enabled(destination, current.state,
                                                    "reset Kasumi Next policy",
                                                    []() { return kasumi::reset_policy(); })
                       ? 0
                       : 1;
        }
        output::err(
            destination,
            "usage: kagamid kasumi policy [show|owner OWNER [allow] [deny] [isolated]|allow "
            "UID...|deny UID...|clear allow|deny|all|reset|apply [config]]\n");
        return 1;
    }
    if (sub == "enable") {
        return apply_config_file(destination, config_file(), false, true);
    }
    if (sub == "disable") {
        if (!kasumi::set_enabled(false)) {
            output::err(destination, "failed to set Kasumi Next enabled state\n");
            return 1;
        }
        return 0;
    }
    if (sub == "clear") {
        if (!kasumi::clear_rules()) {
            output::err(destination, "failed to clear Kasumi Next rules\n");
            return 1;
        }
        mount::kasumi::invalidate_active_state();
        return 0;
    }
    if (sub == "hide-path" || sub == "delete-rule") {
        const std::string path = arg_or_default(args, 2, "");
        if (path.empty() || path.front() != '/') {
            output::err(destination, "Kasumi Next path must be absolute\n");
            return 1;
        }
        const bool ok = sub == "hide-path" ? kasumi::hide_path(path) : kasumi::delete_rule(path);
        if (!ok) {
            output::err(destination, "failed to update Kasumi Next path rule\n");
            return 1;
        }
        return 0;
    }
    if (sub == "fix-mounts") {
        if (!kasumi::fix_mounts()) {
            output::err(destination, "failed to reorder Kasumi Next mount ids\n");
            return 1;
        }
        return 0;
    }
    if (sub == "hide-overlay-xattrs") {
        const std::string path = arg_or_default(args, 2, "");
        if (path.empty() || path.front() != '/') {
            output::err(destination, "kasumi hide-overlay-xattrs requires an absolute path\n");
            return 1;
        }
        if (!kasumi::hide_overlay_xattrs(path)) {
            output::err(destination, "failed to hide overlay xattrs for ", path, "\n");
            return 1;
        }
        return 0;
    }
    if (sub == "mount-hide" || sub == "maps-spoof" || sub == "statfs-spoof" ||
        sub == "selinux-fix") {
        const std::string value = arg_or_default(args, 2, "off");
        const bool on = value == "on" || value == "normal";
        bool ok = false;
        if (sub == "mount-hide") {
            if (value != "off" && value != "on" && value != "normal") {
                output::err(destination, "usage: kagamid kasumi mount-hide off|on|normal\n");
                return 1;
            }
            ok = kasumi::set_mount_hide(on);
        } else if (sub == "maps-spoof") {
            ok = kasumi::set_maps_spoof(on);
        } else if (sub == "statfs-spoof") {
            ok = kasumi::set_statfs_spoof(on);
        } else {
            if (value != "off" && value != "on") {
                output::err(destination, "usage: kagamid kasumi selinux-fix on|off\n");
                return 1;
            }
            ok = kasumi::set_selinux_guard(on);
        }
        if (!ok) {
            output::err(destination, "failed to set Kasumi Next ", sub, "\n");
            return 1;
        }
        return 0;
    }
    print_usage(destination);
    return 1;
}
}  // namespace

#if defined(KAGAMI_EMBEDDED)
namespace {
int handle_lkm(output::Context& destination, Arguments) {
    errno = EOPNOTSUPP;
    output::err(
        destination,
        "Embedded Kasumi Next is owned by YukiSU; external LKM management is unavailable\n");
    return 1;
}
}  // namespace
#else
namespace {
int handle_lkm(output::Context& destination, Arguments args) {
    const auto sub = arg_or_default(args, 1, "");
    if (sub == "set-autoload") {
        const std::string value = arg_or_default(args, 2, "");
        if (value != "on" && value != "off" && value != "1" && value != "0" && value != "true" &&
            value != "false") {
            output::err(destination, "usage: kagamid lkm set-autoload on|off\n");
            return 1;
        }
        const bool on = value == "on" || value == "1" || value == "true";
        if (!lkm::set_autoload(on)) {
            output::err(destination, lkm::last_error(), "\n");
            return 1;
        }
        output::out(destination, "autoload=", (on ? "on" : "off"), "\n");
        return 0;
    }
    if (sub == "set-kmi") {
        const std::string kmi = arg_or_default(args, 2, "");
        if (!lkm::set_kmi_override(kmi)) {
            output::err(destination, lkm::last_error(), "\n");
            return 1;
        }
        return 0;
    }
    if (sub == "clear-kmi") {
        if (!lkm::clear_kmi_override()) {
            output::err(destination, lkm::last_error(), "\n");
            return 1;
        }
        return 0;
    }
    if (sub == "load") {
        const bool already_available = kasumi::is_available();
        if (!lkm::load()) {
            output::err(destination, "failed to load Kasumi Next LKM: ", lkm::last_error(), "\n");
            return 1;
        }
        return already_available ? 0 : apply_config_file(destination, config_file(), true);
    }
    if (sub == "unload" || sub == "force-unload") {
        if (lkm::unload(sub != "force-unload")) {
            return 0;
        }
        output::err(destination, "failed to unload Kasumi Next LKM: ", lkm::last_error(), "\n");
        return 1;
    }
    if (sub == "autoload") {
        const bool enabled = lkm::get_autoload();
        const bool already_available = kasumi::is_available();
        if (!lkm::autoload()) {
            output::err(destination, "Kasumi Next LKM autoload failed: ", lkm::last_error(), "\n");
            return 1;
        }
        if (!enabled) {
            return 0;
        }
        return already_available ? 0 : apply_config_file(destination, config_file(), true);
    }
    if (sub == "status") {
        output::out(destination, "{\"loaded\":", (lkm::is_loaded() ? "true" : "false"),
                    ",\"autoload\":", (lkm::get_autoload() ? "true" : "false"),
                    ",\"kmi_override\":", bounded::quoted(lkm::get_kmi_override()),
                    ",\"detected_kmi\":", bounded::quoted(lkm::current_kmi()),
                    ",\"asset\":", bounded::quoted(lkm::find_asset()),
                    ",\"last_error\":", bounded::quoted(lkm::last_error()), ",\"unload\":");
        print_lkm_unload_status_json(destination);
        output::out(destination, "}\n");
        return 0;
    }
    output::err(destination,
                "usage: kagamid lkm "
                "load|unload|force-unload|status|autoload|set-autoload|set-kmi|clear-kmi\n");
    return 1;
}
}  // namespace

#endif

namespace {
bool root_trace_name(const std::string& name) {
    const auto starts = [&](std::string_view prefix) {
        return name.size() >= prefix.size() && name.compare(0, prefix.size(), prefix) == 0;
    };
    const auto ends = [&](std::string_view suffix) {
        return name.size() >= suffix.size() &&
               name.compare(name.size() - suffix.size(), suffix.size(), suffix) == 0;
    };
    return starts("install-recovery") || starts("magisk") || starts("SuperSU") ||
           starts("app_process_xposed") || starts("libriru") || starts("libzygisk") ||
           starts("libxposed") || name == "daemonsu" || name == "supolicy" ||
           name == ".installed_su_daemon" || name == "Superuser.apk" ||
           name == "XposedBridge.jar" || ends("SuperSUDaemon");
}

// Scan the same root trace locations as NoMount-Suite whiteout.rs. Only
// existing regular files are suggested so the WebUI does not add dead rules.
std::vector<std::string> collect_root_trace_suggestions() {
    static constexpr std::array<std::string_view, 16> scan_dirs = {
        "/system/bin",      "/system/xbin",       "/system/sbin",    "/system/etc",
        "/system/etc/init", "/system/etc/init.d", "/system/addon.d", "/system/framework",
        "/system/lib",      "/system/lib64",      "/system/app",     "/vendor/bin",
        "/vendor/etc/init", "/product/etc/init",  "/system_ext/bin", "/system_ext/etc/init"};
    std::vector<std::string> found;
    for (const auto dir : scan_dirs) {
        std::error_code ec;
        fs::directory_iterator it(fs::path(dir), ec);
        const fs::directory_iterator end;
        if (ec)
            continue;
        for (; !ec && it != end; it.increment(ec)) {
            std::error_code entry_ec;
            const auto name = it->path().filename().string();
            if (!root_trace_name(name) || it->is_symlink(entry_ec) || entry_ec ||
                !it->is_regular_file(entry_ec) || entry_ec)
                continue;
            found.push_back(it->path().string());
            if (found.size() >= 256)
                break;
        }
        if (found.size() >= 256)
            break;
    }
    std::sort(found.begin(), found.end());
    found.erase(std::unique(found.begin(), found.end()), found.end());
    return found;
}

int handle_hide(output::Context& destination, Arguments args) {
    const auto sub = arg_or_default(args, 1, "");
    if (sub == "suggest") {
        const auto suggestions = collect_root_trace_suggestions();
        print_string_array(destination, suggestions);
        output::out(destination, "\n");
        return 0;
    }
    if (sub == "list") {
        const auto rules = load_user_hide_rules();
        if (args.size() == 3 && args[2] == "--details") {
            int settings_error = 0;
            const auto bypasses = mount::load_module_modes(settings_error, "hide_bypass.json");
            if (settings_error)
                return 1;
            output::out(destination, '[');
            bool first = true;
            for (const auto& path : rules) {
                if (!first)
                    output::out(destination, ',');
                first = false;
                output::out(destination, "{\"path\":", bounded::quoted(path),
                            ",\"bypass\":", bypasses.find(path) == "on" ? "true}" : "false}");
            }
            output::out(destination, "]\n");
            return 0;
        }
        print_string_array(destination, rules);
        output::out(destination, "\n");
        return 0;
    }
    if (sub == "add") {
        const std::string raw_path = arg_or_default(args, 2, "");
        const bool bypass = args.size() == 4 && args[3] == "--bypass";
        const bool valid_path_args = args.size() == 3 || (args.size() == 4 && bypass);
        if (!valid_path_args || (bypass && !kasumi::rule_flags_supported(KSM_RULE_BYPASS_POLICY))) {
            output::err(destination, "hide add requires a path and optional --bypass\n");
            return 1;
        }
        std::string path;
        std::string path_error;
        if (!core::normalize_rule_path(raw_path, KSM_USER_HIDE_PATH_MAX - 1, path, path_error)) {
            output::err(destination, "invalid hide path: ", path_error, "\n");
            return 1;
        }
        auto rules = load_user_hide_rules();
        if (std::find(rules.begin(), rules.end(), path) == rules.end()) {
            rules.push_back(path);
        }
        if (!save_bypass(path, bypass, "hide_bypass.json"))
            return 1;
        if (!save_user_hide_rules(rules)) {
            return 1;
        }
        if (kasumi::is_available()) {
            if (!mount::kasumi::update_legacy_user_hide(path, false,
                                                        bypass ? KSM_RULE_BYPASS_POLICY : 0)) {
                output::err(destination, "hide rule saved, but failed to apply it\n");
                return 1;
            }
        }
        return 0;
    }
    if (sub == "remove") {
        const std::string raw_path = arg_or_default(args, 2, "");
        if (args.size() != 3) {
            output::err(destination, "usage: kagamid hide remove <path>\n");
            return 1;
        }
        std::string path;
        std::string path_error;
        if (!core::normalize_rule_path(raw_path, KSM_USER_HIDE_PATH_MAX - 1, path, path_error)) {
            output::err(destination, "invalid hide path: ", path_error, "\n");
            return 1;
        }
        auto rules = load_user_hide_rules();
        rules.erase(std::remove(rules.begin(), rules.end(), path), rules.end());
        if (!save_bypass(path, false, "hide_bypass.json"))
            return 1;
        if (!save_user_hide_rules(rules)) {
            return 1;
        }
        if (kasumi::is_available()) {
            if (!mount::kasumi::update_legacy_user_hide(path, true)) {
                output::err(destination,
                            "hide rule removed from settings, but failed to apply it\n");
                return 1;
            }
        }
        return 0;
    }
    print_usage(destination);
    return 1;
}

int handle_recovery(output::Context& destination, Arguments args) {
    const auto sub = arg_or_default(args, 1, "status");
    if (sub == "boot-completed") {
        mount::recovery_boot_completed();
        output::out(destination, "{\"ok\":true,\"action\":\"boot-completed\"}\n");
        return 0;
    }
    if (sub == "reset") {
        mount::recovery_reset();
        output::out(destination, "{\"ok\":true,\"action\":\"reset\"}\n");
        return 0;
    }
    if (sub == "status") {
        output::out(destination, mount::recovery_status_json(), "\n");
        return 0;
    }
    output::err(destination, "usage: kagamid recovery status|boot-completed|reset\n");
    return 1;
}
}  // namespace

namespace {
int run_command_impl(output::Context& destination, Arguments args) {
    if (!args.empty() && args[0] == "prepare") {
        std::string error;
        const bool ok =
            prepare_runtime(error) &&
            (args.size() < 2 || prepare_package_metadata(std::string_view(args[1]), error)) &&
            logging::prepare_boot_log(error);
        logging::write(ok ? logging::Level::Info : logging::Level::Error, "startup",
                       ok ? "private runtime metadata ready" : error);
        if (!ok)
            output::err(destination, error, '\n');
        return ok ? 0 : 1;
    }
    if (args.empty() || args[0] == "help" || args[0] == "--help" || args[0] == "-h") {
        print_usage(destination);
        return args.empty() ? 1 : 0;
    }
    if (args[0] == "version" || args[0] == "--version") {
        output::out(destination, KAGAMI_VERSION, "\n");
        return 0;
    }
    if (args[0] == "daemon") {
        return run_daemon_command(destination, args);
    }
    if (args[0] == "config") {
        return handle_config(destination, args);
    }
    if (args[0] == "api") {
        return handle_api(destination, args);
    }
    if (args[0] == "module") {
        return handle_module(destination, args);
    }
    if (args[0] == "kasumi") {
        return handle_kasumi(destination, args);
    }
    if (args[0] == "debug") {
        if (args.size() >= 2 && (args[1] == "enable" || args[1] == "disable")) {
            return kasumi::set_debug(args[1] == "enable") ? 0 : 1;
        }
        if (args.size() >= 3 && args[1] == "stealth") {
            return kasumi::set_stealth(args[2] == "enable") ? 0 : 1;
        }
        return 0;
    }
    if (args[0] == "lkm") {
        return handle_lkm(destination, args);
    }
    if (args[0] == "hide") {
        return handle_hide(destination, args);
    }
    if (args[0] == "recovery") {
        return handle_recovery(destination, args);
    }
    if (args[0] == "evasion") {
        const auto action = args.size() > 1 ? std::string_view(args[1]) : std::string_view{};
        const auto arg_at = [&](std::size_t index) {
            return index < args.size() ? std::string(std::string_view(args[index])) : std::string{};
        };
        const auto fail = [&](const std::string& error) {
            output::err(destination, error, '\n');
            return 1;
        };
        if (action == "apply" && args.size() >= 3) {
            if (!mount::kasumi::apply_evasion_profile(arg_at(2))) {
                output::err(destination, "evasion apply failed\n");
                return 1;
            }
            // The stealth profile only stores uname override fields. Its
            // independent switch comes from the Kagami config.
            std::string uname_error;
            if (!mount::kasumi::apply_uname_config(current_config(), uname_error))
                return fail(uname_error);
            return 0;
        }
        if (action == "clear" && args.size() >= 2) {
            if (!mount::kasumi::clear_evasion_rules()) {
                output::err(destination, "evasion clear failed\n");
                return 1;
            }
            return 0;
        }
        if (action == "show" && args.size() >= 2) {
            std::string out;
            std::string error;
            if (!mount::kasumi::evasion_profile_json(out, error))
                return fail(error);
            output::out(destination, out);
            return 0;
        }
        if (action == "camo" && args.size() >= 5) {
            const auto verb = std::string_view(args[2]);
            std::int32_t uid = 0;
            if (!parse_evasion_uid(arg_at(3), uid))
                return fail("evasion: invalid uid");
            std::string error;
            if (verb == "add" && args.size() >= 6) {
                if (!mount::kasumi::evasion_add_camo_rule(uid, arg_at(4), arg_at(5), error))
                    return fail(error);
                return 0;
            }
            if (verb == "del") {
                if (!mount::kasumi::evasion_remove_camo_rule(uid, arg_at(4), error))
                    return fail(error);
                return 0;
            }
        }
        if (action == "property" && args.size() >= 3 && std::string_view(args[2]) == "preset") {
            if (args.size() != 4 || std::string_view(args[3]) != "general") {
                return fail("usage: kagamid evasion property preset general");
            }
            std::string error;
            if (!mount::kasumi::evasion_apply_property_preset(error))
                return fail(error);
            return 0;
        }
        if (action == "property" && args.size() >= 5) {
            const auto verb = std::string_view(args[2]);
            std::string error;
            if (verb == "add") {
                std::uint32_t flags = 0;
                if (args.size() >= 6) {
                    const auto flag_text = arg_at(5);
                    if (flag_text != "0" && flag_text != "2")
                        return fail("evasion: property flags must be 0 or 2");
                    flags = flag_text == "2" ? KSM_PROP_FLAG_PREFIX : 0U;
                }
                if (!mount::kasumi::evasion_add_property_rule(arg_at(3), arg_at(4), flags, error))
                    return fail(error);
                return 0;
            }
            if (verb == "del") {
                if (!mount::kasumi::evasion_remove_property_rule(arg_at(3), error))
                    return fail(error);
                return 0;
            }
        }
        if (action == "whiteout" && args.size() >= 4) {
            const auto verb = std::string_view(args[2]);
            std::string error;
            if (verb == "add") {
                if (!mount::kasumi::evasion_add_whiteout_rule(arg_at(3), error))
                    return fail(error);
                return 0;
            }
            if (verb == "del") {
                if (!mount::kasumi::evasion_remove_whiteout_rule(arg_at(3), error))
                    return fail(error);
                return 0;
            }
        }
        output::err(
            destination,
            "usage: kagamid evasion apply <profile.json>|show|clear\n"
            "  kagamid evasion camo add <uid> <orig_comm> <masked_comm>|del <uid> <orig_comm>\n"
            "  kagamid evasion property add <name> <value> [0|2]|del <name>|preset general\n"
            "  kagamid evasion whiteout add <path>|del <path>\n");
        return 1;
    }

    print_usage(destination);
    return 1;
}

}  // namespace

int run_command(output::Context& destination, Arguments args) {
    const auto sub = arg_or_default(args, 1, "");
    const auto group = args.empty() ? std::string_view{} : std::string_view(args.front());
    const auto policy_action = arg_or_default(args, 2, "show");
    const bool module_mutation = group == "module" && sub != "list" && sub != "check-conflicts" &&
                                 sub != "preview-backends" && sub != "set-mode" &&
                                 sub != "set-mode-if" && sub != "set-bypass" && sub != "add-rule" &&
                                 sub != "remove-rule";
    const bool kasumi_mutation =
        group == "kasumi" && sub != "version" && sub != "list" && sub != "features" &&
        sub != "hooks" && sub != "conflicts" && sub != "ack-conflicts" &&
        !(sub == "policy" && (policy_action == "show" || policy_action == "state"));
    const bool lkm_mutation = group == "lkm" && (sub == "load" || sub == "unload" ||
                                                 sub == "force-unload" || sub == "autoload");
    const bool changes_runtime = module_mutation || kasumi_mutation || lkm_mutation ||
                                 (group == "config" && sub == "apply") ||
                                 (group == "hide" && (sub == "add" || sub == "remove"));
    if (!changes_runtime) {
        return run_command_impl(destination, args);
    }
    mount::module_runtime::Operation operation;
    const int result = run_command_impl(destination, args);
    const int saved_errno = errno;
    operation.finish(result == 0);
    errno = saved_errno;
    return result;
}

namespace {
bool is_query(Arguments args) {
    if (args.empty())
        return true;
    const auto sub = arg_or_default(args, 1, "");
    return args[0] == "api" || args[0] == "version" || args[0] == "help" ||
           (args[0] == "config" && (sub == "show" || sub == "checkpoint-diff")) ||
           (args[0] == "module" &&
            (sub == "list" || sub == "check-conflicts" || sub == "preview-backends")) ||
           (args[0] == "hide" && sub == "list") ||
           (args[0] == "kasumi" && (sub == "version" || sub == "list" || sub == "features" ||
                                    sub == "hooks" || sub == "conflicts")) ||
           (args[0] == "evasion" && sub == "show") || (args[0] == "recovery" && sub == "status");
}

std::string operation_description(Arguments args) {
    if (args.empty())
        return "help";
    std::string result{std::string_view(args[0])};
    if (args.size() > 1) {
        result += " ";
        result += std::string_view(args[1]);
    }
    if (args[0] == "config" && args.size() == 3 && args[1] == "merge-json") {
        JsonValue patch;
        std::string error;
        if (parse_json(std::string(std::string_view(args[2])), patch, error) && patch.is_object()) {
            result += " keys=";
            const std::set<std::string> public_values = {"debug",
                                                         "verbose",
                                                         "kasumi_enabled",
                                                         "builtin_mount_enabled",
                                                         "enable_kernel_debug",
                                                         "enable_stealth",
                                                         "enable_mount_hide",
                                                         "enable_maps_spoof",
                                                         "enable_statfs_spoof",
                                                         "enable_overlay_xattr_hide",
                                                         "enable_selinux_fix",
                                                         "overlayfs_enabled",
                                                         "magic_mount_enabled",
                                                         "fs_type",
                                                         "mount_backend",
                                                         "mountsource"};
            for (const auto& item : patch.object_value) {
                result += item.first;
                if (public_values.count(item.first))
                    result += "=" + stringify_json(item.second);
                result += ",";
            }
        }
    } else if ((args[0] == "module" || args[0] == "hide" || args[0] == "lkm") && args.size() > 2) {
        result += " target=" + json_quote(std::string(std::string_view(args[2])));
        if (args.size() > 3)
            result += " value=" + json_quote(std::string(std::string_view(args[3])));
        if (args.size() > 4)
            result += " mode=" + json_quote(std::string(std::string_view(args[4])));
    }
    return result;
}
}  // namespace

CommandResult run_command_capture(Arguments args, output::Context& destination) {
    destination.out.reset();
    destination.err.reset();
    destination.error = 0;
    const auto started = std::chrono::steady_clock::now();
    const auto level = is_query(args) ? logging::Level::Debug : logging::Level::Info;
    const bool log_operation = logging::enabled(level);
    const auto operation = log_operation ? operation_description(args) : std::string{};
    if (log_operation)
        logging::write(level, "command", "begin " + operation);
    errno = 0;
    int exit_code = run_command(destination, args);
    int error_number = exit_code == 0 ? 0 : (errno != 0 ? errno : EIO);
    if (destination.error) {
        exit_code = 1;
        error_number = destination.error;
        destination.out.reset();
        destination.err.reset();
        destination.error = 0;
        output::err(destination, "command output exceeds prepared capacity\n");
    }
    if (log_operation || exit_code != 0) {
        const auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
                                 std::chrono::steady_clock::now() - started)
                                 .count();
        logging::write(exit_code == 0 ? level : logging::Level::Error, "command",
                       (log_operation ? operation : operation_description(args)) +
                           " result=" + (exit_code == 0 ? "ok" : "failed") + " exit=" +
                           std::to_string(exit_code) + " errno=" + std::to_string(error_number) +
                           " elapsed_ms=" + std::to_string(elapsed));
    }
    if (!destination.err.view().empty())
        logging::write(exit_code == 0 ? logging::Level::Warning : logging::Level::Error, "command",
                       (log_operation ? operation : operation_description(args)) + ": " +
                           std::string(destination.err.view()));
    return {exit_code, error_number, destination.out.view(), destination.err.view()};
}

}  // namespace kagami
