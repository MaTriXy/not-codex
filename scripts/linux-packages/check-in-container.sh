#!/usr/bin/env bash
# Runs inside the check image as root. build.sh starts it.
set -euo pipefail

cd /output
appimage="$(ls -t -- *.AppImage | head -n 1)"
deb="$(ls -t -- *.deb | head -n 1)"
useradd --create-home checker
install -d -o checker /tmp/pictures
save_pictures() {
  install -d /output/check
  cp -- /tmp/pictures/*.png /output/check/ && chown -R "$OWNER" /output/check
}
trap save_pictures EXIT

first_screen() {
  local name="$1"
  shift
  echo "Opening the $name with an empty home."
  runuser -u checker -- dbus-run-session -- xvfb-run --auto-servernum \
    --server-args="-screen 0 1440x900x24" \
    env LD_LIBRARY_PATH=/opt/check /opt/check/node /first-screen.ts --home "/home/checker/$name" --screenshot "/tmp/pictures/$name.png" \
    --expect "Set up your agents" -- "$@"
}

# The .deb goes first: it installs the libraries, and the AppImage expects a desktop to have them.
apt-get install -y --no-install-recommends "./$deb" >/tmp/apt.log 2>&1 || { cat /tmp/apt.log && exit 1; }
dpkg-query --show --showformat='${Package} ${Version}: ${Status}\n' notcodex
desktop="$(dpkg -L notcodex | grep '/applications/.*\.desktop$')"
grep -E '^(Name|Exec|Icon|MimeType|StartupWMClass)=' "$desktop"
first_screen deb "$(command -v notcodex)"

# Containers have no FUSE, so the AppImage unpacks itself.
cp -- "$appimage" /tmp/app.AppImage
chmod 0755 /tmp/app.AppImage
first_screen appimage /tmp/app.AppImage --appimage-extract-and-run
