# Keep these the original license texts, not copies embedded in HTML comments.
function(stage_license source destination)
    if(NOT EXISTS "${source}" OR IS_DIRECTORY "${source}")
        message(FATAL_ERROR "Missing package license: ${source}")
    endif()
    file(SIZE "${source}" bytes)
    if(bytes EQUAL 0)
        message(FATAL_ERROR "Empty package license: ${source}")
    endif()
    configure_file("${source}" "${destination}" COPYONLY)
endfunction()

stage_license("${SOURCE_ROOT}/LICENSE" "${PACKAGE_ROOT}/LICENSE")
stage_license("${SOURCE_ROOT}/third_party/lkmloader/LICENSE"
              "${PACKAGE_ROOT}/licenses/lkmloader-MIT.txt")
if(INCLUDE_WEBUI)
    foreach(name IN ITEMS webui material lit tslib lucide morphdom)
        stage_license("${SOURCE_ROOT}/webui/assets/LICENSE.${name}"
                      "${PACKAGE_ROOT}/licenses/webui/LICENSE.${name}")
    endforeach()
endif()
