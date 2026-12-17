# A package describes its source revision, not which engines ran on a device.
file(REMOVE "${PACKAGE_ROOT}/kagami.revision")
if(NOT EXISTS "${SOURCE_ROOT}/.git")
    return()
endif()
execute_process(
    COMMAND git rev-parse --verify HEAD
    WORKING_DIRECTORY "${SOURCE_ROOT}"
    RESULT_VARIABLE status OUTPUT_VARIABLE revision ERROR_QUIET
    OUTPUT_STRIP_TRAILING_WHITESPACE)
string(LENGTH "${revision}" length)
if(status STREQUAL "0" AND (length EQUAL 40 OR length EQUAL 64)
   AND revision MATCHES "^[0-9a-f]+$")
    file(WRITE "${PACKAGE_ROOT}/kagami.revision" "${revision}\n")
endif()
