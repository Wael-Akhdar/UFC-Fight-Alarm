#!/bin/sh
set -eu

cd "$(dirname "$0")"
app=../../ios/Ringside
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Compile the real models and alarm logic without the HTTP client or iOS imports.
sed '/^enum Server {/,$d' "$app/Models.swift" > "$work/Models.swift"
{
    echo 'import Foundation'
    sed '/^import /d' "$app/Alerts.swift"
} > "$work/Alerts.swift"

swiftc -swift-version 5 -parse-as-library "$work/Models.swift" "$work/Alerts.swift" \
    "$app/Programme.swift" ProgrammeTests.swift Platform.swift WakeTests.swift -o "$work/WakeTests"
HOME="$work" XDG_CONFIG_HOME="$work" "$work/WakeTests"
