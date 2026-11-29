#!/usr/bin/env bash
# Runs the platform-independent logic tests of every package with the Linux
# Swift toolchain (UI, ARKit, AVFoundation and Speech code is compiled out).
set -euo pipefail
cd "$(dirname "$0")/../Packages"
status=0
for pkg in Core Networking DesignSystem Auth FaceScan ARMirror VoiceClinic EmergencyAssist Copilot; do
  [ -f "$pkg/Package.swift" ] || continue
  echo "::group::swift test $pkg"
  if ! (cd "$pkg" && swift test --parallel 2>&1); then
    echo "::error::$pkg tests failed"
    status=1
  fi
  echo "::endgroup::"
done
exit $status
