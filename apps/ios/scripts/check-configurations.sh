#!/usr/bin/env bash
# Proves on macOS that the build configurations behave as promised (CI job "Configurations"):
#   1. TestServer and Release fail with a clear message while API_BASE_URL is empty;
#   2. with a value they build, and their products contain neither the development API
#      (mock server, development seed, Simulator camera) nor the "ambiente de demonstração" label;
#   3. the Debug product does contain them (so the search in 2 really looks).
# Usage: scripts/check-configurations.sh <simulator-udid> [derived-data-dir]
set -euo pipefail
cd "$(dirname "$0")/.."
udid="${1:?simulator udid}"
derived="${2:-$PWD/build/ConfigCheck}"
# Type names (also in Swift metadata), the label resource and its text. Not "DevelopmentAPI": the
# app keeps a `usesDevelopmentAPI` flag (always false outside Debug).
markers=(MockAPIClient DevelopmentSeed SimulatedCaptureSource DevelopmentMessages "Ambiente de demonstração")
fail() { echo "::error::$*"; exit 1; }

build() { # configuration, then extra build settings
  local configuration="$1"; shift
  xcodebuild build \
    -project ProfessionalApp.xcodeproj -scheme ProfessionalApp -configuration "$configuration" \
    -destination "id=$udid" -derivedDataPath "$derived" -skipPackagePluginValidation \
    CODE_SIGNING_ALLOWED=NO "$@"
}

product() { echo "$derived/Build/Products/$1-iphonesimulator/ProfessionalApp.app"; }

# Every file of the bundle, the executable included, searched for the markers (UTF-8 bytes).
found_markers() {
  local app="$1" hits=()
  for m in "${markers[@]}"; do
    if grep -rlaF -- "$m" "$app" >/dev/null 2>&1; then hits+=("$m"); fi
  done
  echo "${hits[*]:-}"
}

for configuration in TestServer Release; do
  echo "::group::$configuration without API_BASE_URL must fail"
  log="$derived/$configuration-empty.log"
  mkdir -p "$derived"
  if build "$configuration" API_BASE_URL= ASSOCIATED_DOMAIN=app.example.invalid > "$log" 2>&1; then
    fail "$configuration built without API_BASE_URL"
  fi
  grep -F "API_BASE_URL is empty for the $configuration configuration" "$log" \
    || { tail -40 "$log"; fail "$configuration failed, but not with the API_BASE_URL message"; }
  echo "::endgroup::"

  echo "::group::$configuration with its values builds without the development API"
  build "$configuration" API_BASE_URL=https://api.example.invalid ASSOCIATED_DOMAIN=app.example.invalid > "$derived/$configuration.log" 2>&1 \
    || { tail -80 "$derived/$configuration.log"; fail "$configuration did not build with its values"; }
  hits="$(found_markers "$(product "$configuration")")"
  [ -z "$hits" ] || fail "$configuration contains development code: $hits"
  plutil -extract AFAPIBaseURL raw "$(product "$configuration")/Info.plist" 2>/dev/null | grep -qx "https://api.example.invalid" \
    || plutil -p "$(product "$configuration")/Info.plist" | grep -F "https://api.example.invalid" \
    || fail "$configuration does not carry API_BASE_URL in its Info.plist"
  echo "$configuration: no development API, API_BASE_URL set"
  echo "::endgroup::"
done

echo "::group::Debug contains the development API (the search works)"
build Debug > "$derived/Debug.log" 2>&1 || { tail -80 "$derived/Debug.log"; fail "Debug did not build"; }
hits="$(found_markers "$(product Debug)")"
for m in MockAPIClient DevelopmentMessages "Ambiente de demonstração"; do
  case " $hits " in *"$m"*) ;; *) fail "the Debug product should contain $m (found: $hits)";; esac
done
echo "Debug: $hits"
echo "::endgroup::"
