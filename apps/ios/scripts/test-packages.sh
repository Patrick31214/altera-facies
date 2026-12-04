#!/usr/bin/env bash
# Builds and tests every Swift package on an iOS Simulator (macOS runners).
# Usage: test-packages.sh <simulator-udid> [results-dir]
set -euo pipefail
udid="$1"
results="${2:-$PWD/build/results}"
mkdir -p "$results"
cd "$(dirname "$0")/../Packages"
status=0
for pkg in Core Networking DesignSystem Auth FaceScan ARMirror VoiceClinic EmergencyAssist Copilot; do
  [ -f "$pkg/Package.swift" ] || continue
  echo "::group::xcodebuild test $pkg"
  rm -rf "$results/$pkg.xcresult"
  # A package with several products (Networking and NetworkingMock) gets a "<name>-Package"
  # scheme that holds every test target.
  scheme="$pkg"
  if (cd "$pkg" && xcodebuild -list 2>/dev/null | grep -qx "        $pkg-Package"); then scheme="$pkg-Package"; fi
  if ! (cd "$pkg" && set -o pipefail && xcodebuild test \
      -scheme "$scheme" \
      -destination "id=$udid" \
      -resultBundlePath "$results/$pkg.xcresult" \
      -skipPackagePluginValidation \
      CODE_SIGNING_ALLOWED=NO 2>&1 | xcbeautify --renderer github-actions); then
    echo "::error::$pkg failed on the iOS Simulator"
    status=1
  fi
  echo "::endgroup::"
done
exit $status
