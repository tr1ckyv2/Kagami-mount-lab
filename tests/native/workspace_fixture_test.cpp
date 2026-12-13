// SPDX-License-Identifier: MIT
#include "mount/workspace_fixture.hpp"

using namespace kagami::mount::workspace_fixture;
static_assert(valid_boot("6b2b48f8-2cdf-41dd-bf1c-a93a0015007d"));
static_assert(!valid_boot("6b2b48f8-2cdf-41dd-bf1c-a93a0015007-"));
static_assert(!valid_boot("../6b2b48f8-2cdf-41dd-bf1c-a93a001500"));
static_assert(fixture_bytes("empty") == "{\"preset\":\"empty\",\"items\":[]}\n");
static_assert(fixture_bytes("sample") == "{\"preset\":\"sample\",\"items\":[\"example\"]}\n");
static_assert(fixture_bytes("off").empty());
static_assert(fixture_bytes("/data/data/com.example").empty());
int main() {}
