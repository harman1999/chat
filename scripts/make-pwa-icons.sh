#!/usr/bin/env bash
#
# Renders the app icons (home-screen icon, Android maskable icon, iPhone touch icon) from the
# Helix mark, using headless Chrome. Run it again only if the logo or brand colour changes.
#
#   ./scripts/make-pwa-icons.sh
#
# Output: public/icons/icon-192.png, icon-512.png, icon-maskable-512.png and src/app/apple-icon.png.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
CHROME="${CHROME:-$(command -v google-chrome || command -v chromium || command -v chromium-browser)}"
[ -n "$CHROME" ] || { echo "Chrome or Chromium is needed to render the icons."; exit 1; }
work="$(mktemp -d)"; trap 'rm -r "$work"' EXIT

# The brand blue (globals.css --accent, oklch(0.555 0.185 258)) and the mark from AppLogo.
page() { # size, scale of the mark inside the square (1 = fills 100%)
  cat > "$work/icon.html" <<HTML
<!doctype html><meta charset="utf-8"><style>html,body{margin:0;width:$1px;height:$1px;background:oklch(0.555 0.185 258);overflow:hidden}
svg{position:absolute;left:50%;top:50%;width:$2%;height:$2%;transform:translate(-50%,-50%)}</style>
<svg viewBox="0 0 24 24" fill="none"><path d="M6 3.5c0 4.2 12 4.6 12 8.5s-12 4.3-12 8.5" stroke="#fcfcfc" stroke-width="2.1" stroke-linecap="round"/>
<path d="M18 3.5c0 4.2-12 4.6-12 8.5s12 4.3 12 8.5" stroke="#fcfcfc" stroke-width="2.1" stroke-linecap="round" opacity="0.5"/></svg>
HTML
}
render() { # file, size, mark scale
  page "$2" "$3"
  "$CHROME" --headless=new --no-sandbox --hide-scrollbars --force-device-scale-factor=1 --window-size="$2,$2" \
    --screenshot="$1" "file://$work/icon.html" >/dev/null 2>&1
}
render public/icons/icon-192.png 192 58
render public/icons/icon-512.png 512 58
# Maskable: the platform crops it to a circle or squircle, so the mark stays inside the central 60 %.
render public/icons/icon-maskable-512.png 512 44
render src/app/apple-icon.png 180 58
ls -l public/icons src/app/apple-icon.png
