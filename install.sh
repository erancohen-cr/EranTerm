#!/bin/bash
# Install the latest EranTerm on macOS (Apple silicon):
#   curl -fsSL https://raw.githubusercontent.com/erancohen-cr/EranTerm/main/install.sh | bash
# Files fetched by curl carry no quarantine attribute, so the unsigned app opens without a Gatekeeper warning.
set -euo pipefail

main() { # a function, so a half-downloaded script runs nothing
  local base=${ERANTERM_BASE:-https://github.com/erancohen-cr/EranTerm/releases/latest/download}
  local dest=${INSTALL_DIR:-/Applications}
  [ "$(uname -s)" = Darwin ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null)" = 1 ] || { echo "EranTerm needs a Mac with Apple silicon." >&2; exit 1; }
  [ -w "$dest" ] || { echo "No permission to write to $dest (an administrator account is needed)." >&2; exit 1; }
  ! pgrep -f "^$dest/EranTerm.app/Contents/MacOS/EranTerm" >/dev/null || { echo "Quit EranTerm first, then run this again." >&2; exit 1; }

  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  local yml name sum
  yml=$(curl -fsSL "$base/latest-mac.yml")
  name=$(awk '/url: .*-arm64-mac\.zip/ { print $3; exit }' <<<"$yml")
  sum=$(awk '/url: .*-arm64-mac\.zip/ { f = 1 } f && /sha512:/ { print $2; exit }' <<<"$yml")
  [ -n "$name" ] && [ -n "$sum" ] || { echo "Could not read the latest release." >&2; exit 1; }

  echo "Downloading $name..."
  curl -fL --progress-bar -o "$tmp/app.zip" "$base/$name"
  [ "$(openssl dgst -sha512 -binary "$tmp/app.zip" | openssl base64 -A)" = "$sum" ] || { echo "The download is damaged (checksum mismatch)." >&2; exit 1; }
  ditto -x -k "$tmp/app.zip" "$tmp"
  [ -d "$tmp/EranTerm.app" ] || { echo "The download has no EranTerm.app." >&2; exit 1; }

  rm -rf "$dest/EranTerm.app"
  mv "$tmp/EranTerm.app" "$dest/"
  echo "Installed $dest/EranTerm.app"
  [ -n "${ERANTERM_NO_OPEN:-}" ] || open "$dest/EranTerm.app"
}

main "$@"
