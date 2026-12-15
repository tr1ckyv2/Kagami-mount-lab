# Deliberately separate from the Android binary, LKM loader and package targets.
enable_testing()

# Shared fixture sources compile once per build directory.
add_library(kagami_host_core STATIC
    src/core/config.cpp
    src/core/flat_json.cpp
    src/core/json_value.cpp
    src/core/log.cpp
    src/core/runtime.cpp
)
target_include_directories(kagami_host_core PUBLIC include src)
target_compile_options(kagami_host_core PRIVATE -Wall -Wextra)

function(kagami_host_check name)
    add_executable(host_${name} tests/native/${name}_test.cpp ${ARGN})
    target_include_directories(host_${name} PRIVATE include src)
    target_compile_options(host_${name} PRIVATE -Wall -Wextra -UNDEBUG)
    add_test(NAME ${name} COMMAND host_${name})
    set_tests_properties(${name} PROPERTIES TIMEOUT 15)
endfunction()

kagami_host_check(config_read)
target_link_libraries(host_config_read PRIVATE kagami_host_core)
kagami_host_check(diagnostic_log)
target_link_libraries(host_diagnostic_log PRIVATE kagami_host_core)
kagami_host_check(module_scan src/mount/module_scan.cpp)
kagami_host_check(mount_diagnostics)
kagami_host_check(update_preview)
kagami_host_check(workspace_fixture)
kagami_host_check(overlay_preflight)
kagami_host_check(magic_rollback_order)
kagami_host_check(evasion_profile src/mount/kasumi_evasion_profile.cpp src/core/json_value.cpp)
kagami_host_check(path_rules)
