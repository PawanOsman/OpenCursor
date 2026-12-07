#!/usr/bin/env bash
# OpenCursor server installer for Linux (x64 and arm64, systemd).
#
#   curl -fsSL https://raw.githubusercontent.com/PawanOsman/OpenCursor/main/scripts/install-server.sh | sudo bash
#
# Downloads the latest release from GitHub, installs it to /opt/opencursor, creates a service user and a systemd service that runs
# OpenCursor in server mode on 0.0.0.0:4317 with a random access token, and prints the sign-in link.
#
# Options (as arguments after `bash -s --`, or as environment variables):
#   --version X      OPENCURSOR_VERSION   release tag to install (default: latest)
#   --port N         OPENCURSOR_PORT      listen port (default 4317; used when the config is first created)
#   --tunnel         OPENCURSOR_TUNNEL=1  also open a Cloudflare quick tunnel (needs cloudflared installed)
#   --user NAME      OPENCURSOR_USER      service account (default: opencursor)
#   --uninstall                           remove the service and the program (keeps the data)
#   --purge                               with --uninstall: also delete the data and the service account
# Re-running upgrades the program and keeps the existing configuration and token.
set -eu

REPO="PawanOsman/OpenCursor"
VERSION="${OPENCURSOR_VERSION:-latest}"
PORT="${OPENCURSOR_PORT:-4317}"
TUNNEL="${OPENCURSOR_TUNNEL:-0}"
SERVICE_USER="${OPENCURSOR_USER:-opencursor}"
INSTALL_DIR="/opt/opencursor"
UNIT="/etc/systemd/system/opencursor.service"
UNINSTALL=0
PURGE=0

while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="${2:?--version needs a value}"; shift 2 ;;
    --port) PORT="${2:?--port needs a value}"; shift 2 ;;
    --tunnel) TUNNEL=1; shift ;;
    --user) SERVICE_USER="${2:?--user needs a value}"; shift 2 ;;
    --uninstall) UNINSTALL=1; shift ;;
    --purge) PURGE=1; shift ;;
    -h|--help) sed -n '2,17p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1" >&2; exit 2 ;;
  esac
done

say() { printf '==> %s\n' "$*"; }
die() { printf 'Error: %s\n' "$*" >&2; exit 1; }

[ "$(uname -s)" = "Linux" ] || die "This installer is for Linux."
[ "$(id -u)" -eq 0 ] || die "Run it as root: curl -fsSL <url> | sudo bash"
command -v systemctl >/dev/null 2>&1 || die "systemd is required (systemctl not found)."
case "$PORT" in ''|*[!0-9]*) die "Port must be a number." ;; esac
[ "$PORT" -ge 1024 ] && [ "$PORT" -le 65535 ] || die "Port must be between 1024 and 65535."
case "$SERVICE_USER" in ''|*[!a-z0-9_-]*) die "The service account name may only use a-z, 0-9, _ and -." ;; esac

if [ "$UNINSTALL" -eq 1 ]; then
  say "Stopping and removing the service"
  systemctl disable --now opencursor.service >/dev/null 2>&1 || true
  rm -f "$UNIT"; systemctl daemon-reload
  rm -rf "$INSTALL_DIR"
  if [ "$PURGE" -eq 1 ]; then
    home="$(getent passwd "$SERVICE_USER" | cut -d: -f6 || true)"
    userdel "$SERVICE_USER" >/dev/null 2>&1 || true
    [ -n "$home" ] && [ "$home" != "/" ] && rm -rf "$home"
    say "Removed the data and the $SERVICE_USER account"
  else
    say "Kept the data and the $SERVICE_USER account (add --purge to delete them)"
  fi
  exit 0
fi

command -v curl >/dev/null 2>&1 || die "curl is required."
command -v tar >/dev/null 2>&1 || die "tar is required."

case "$(uname -m)" in
  x86_64|amd64) ARCH="x64" ;;
  aarch64|arm64) ARCH="arm64" ;;
  *) die "Unsupported CPU: $(uname -m) (x64 and arm64 are supported)." ;;
esac

# Libraries the Electron runtime loads even without a screen. Best effort: a missing one shows up as an error in the service log.
install_libs() {
  if command -v apt-get >/dev/null 2>&1; then
    say "Installing runtime libraries (apt)"
    apt-get update -qq >/dev/null 2>&1 || true
    local audio="libasound2"; apt-cache show libasound2t64 >/dev/null 2>&1 && audio="libasound2t64"
    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq libgtk-3-0 libnss3 "$audio" libgbm1 libxss1 libxtst6 libatk-bridge2.0-0 libcups2 ca-certificates >/dev/null 2>&1 \
      || say "Some runtime libraries could not be installed; if the service fails to start, install libgtk-3, libnss3 and libasound2."
  elif command -v dnf >/dev/null 2>&1; then
    say "Installing runtime libraries (dnf)"
    dnf install -y -q gtk3 nss alsa-lib mesa-libgbm libXScrnSaver libXtst at-spi2-atk cups-libs >/dev/null 2>&1 || say "Some runtime libraries could not be installed."
  elif command -v yum >/dev/null 2>&1; then
    say "Installing runtime libraries (yum)"
    yum install -y -q gtk3 nss alsa-lib mesa-libgbm libXScrnSaver libXtst at-spi2-atk cups-libs >/dev/null 2>&1 || say "Some runtime libraries could not be installed."
  else
    say "Unknown package manager: make sure GTK 3, NSS and ALSA libraries are installed."
  fi
}

if [ "$VERSION" = "latest" ]; then API="https://api.github.com/repos/$REPO/releases/latest"; else API="https://api.github.com/repos/$REPO/releases/tags/$VERSION"; fi
say "Looking up the release ($VERSION)"
META="$(curl -fsSL -H 'Accept: application/vnd.github+json' "$API")" || die "Could not read the release from GitHub ($API)."
URL="$(printf '%s' "$META" | grep -o "\"browser_download_url\": *\"[^\"]*linux-$ARCH\.tar\.gz\"" | head -n1 | sed 's/.*"\(https[^"]*\)"/\1/')"
[ -n "$URL" ] || die "That release has no linux-$ARCH.tar.gz file."
SUMS_URL="$(printf '%s' "$META" | grep -o '"browser_download_url": *"[^"]*SHA256SUMS.txt"' | head -n1 | sed 's/.*"\(https[^"]*\)"/\1/')"
FILE="${URL##*/}"

TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
say "Downloading $FILE"
curl -fL --progress-bar -o "$TMP/$FILE" "$URL" || die "Download failed."
if [ -n "$SUMS_URL" ] && command -v sha256sum >/dev/null 2>&1; then
  curl -fsSL -o "$TMP/SHA256SUMS.txt" "$SUMS_URL" || die "Could not download SHA256SUMS.txt."
  WANT="$(grep " \*\?$FILE\$" "$TMP/SHA256SUMS.txt" | head -n1 | cut -d' ' -f1)"
  [ -n "$WANT" ] || die "$FILE is not listed in SHA256SUMS.txt."
  GOT="$(sha256sum "$TMP/$FILE" | cut -d' ' -f1)"
  [ "$WANT" = "$GOT" ] || die "Checksum mismatch for $FILE; not installing."
  say "Checksum verified"
else
  say "Skipping the checksum (no SHA256SUMS.txt or sha256sum)"
fi

install_libs

say "Installing to $INSTALL_DIR"
mkdir -p "$TMP/extract"
tar -xzf "$TMP/$FILE" -C "$TMP/extract" --strip-components=1
[ -x "$TMP/extract/opencursor" ] || die "The package has no opencursor executable."
systemctl stop opencursor.service >/dev/null 2>&1 || true
rm -rf "$INSTALL_DIR.old"; [ -d "$INSTALL_DIR" ] && mv "$INSTALL_DIR" "$INSTALL_DIR.old"
mv "$TMP/extract" "$INSTALL_DIR"
chown -R root:root "$INSTALL_DIR"
# Chromium's sandbox helper must be setuid root unless user namespaces are open to everyone.
[ -f "$INSTALL_DIR/chrome-sandbox" ] && chmod 4755 "$INSTALL_DIR/chrome-sandbox"
rm -rf "$INSTALL_DIR.old"

if ! id "$SERVICE_USER" >/dev/null 2>&1; then
  say "Creating the $SERVICE_USER account"
  useradd --system --create-home --home-dir "/var/lib/$SERVICE_USER" --shell /usr/sbin/nologin "$SERVICE_USER" 2>/dev/null \
    || useradd --system --create-home --home-dir "/var/lib/$SERVICE_USER" --shell /sbin/nologin "$SERVICE_USER"
fi
HOME_DIR="$(getent passwd "$SERVICE_USER" | cut -d: -f6)"
[ -n "$HOME_DIR" ] || die "Could not find the home folder of $SERVICE_USER."
CONFIG_DIR="$HOME_DIR/.opencursor"; CONFIG="$CONFIG_DIR/server.json"
mkdir -p "$CONFIG_DIR" "$HOME_DIR/workspace"

NEW_TOKEN=""
if [ ! -f "$CONFIG" ]; then
  # 12 letters and digits, from the system's random source.
  NEW_TOKEN="$(head -c 256 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | cut -c1-12)"
  [ "${#NEW_TOKEN}" -eq 12 ] || die "Could not generate a token."
  TUNNEL_JSON=false; [ "$TUNNEL" = "1" ] || [ "$TUNNEL" = "true" ] && TUNNEL_JSON=true
  umask 077
  cat > "$CONFIG" <<EOF
{
  "host": "0.0.0.0",
  "port": $PORT,
  "tunnel": $TUNNEL_JSON,
  "token": "$NEW_TOKEN",
  "workspace": "$HOME_DIR/workspace"
}
EOF
  say "Wrote $CONFIG"
else
  say "Keeping the existing configuration $CONFIG"
fi
chown -R "$SERVICE_USER": "$HOME_DIR"
chmod 700 "$CONFIG_DIR"; chmod 600 "$CONFIG"

say "Creating the systemd service"
cat > "$UNIT" <<EOF
[Unit]
Description=OpenCursor server
After=network-online.target
Wants=network-online.target

[Service]
User=$SERVICE_USER
Environment=HOME=$HOME_DIR
WorkingDirectory=$HOME_DIR
ExecStart=$INSTALL_DIR/opencursor --server --ozone-platform=headless --disable-gpu
Restart=on-failure
RestartSec=5
TimeoutStopSec=30

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now opencursor.service >/dev/null 2>&1
sleep 6
if ! systemctl is-active --quiet opencursor.service; then
  journalctl -u opencursor.service -n 25 --no-pager 2>/dev/null || true
  die "The service did not start. See the log above (journalctl -u opencursor)."
fi

# Read the settings back, so an upgrade shows the real port and token.
read_json() { grep -o "\"$1\": *\"\?[^\",}]*" "$CONFIG" | head -n1 | sed 's/.*: *"\{0,1\}//'; }
PORT_NOW="$(read_json port)"; TOKEN_NOW="$(read_json token)"
IP="$(hostname -I 2>/dev/null | cut -d' ' -f1)"; [ -n "$IP" ] || IP="localhost"
echo
say "OpenCursor server is running."
echo "    Sign in:   http://$IP:$PORT_NOW/#token=$TOKEN_NOW"
echo "    Token:     $TOKEN_NOW"
echo "    Config:    $CONFIG   (edit, then: sudo systemctl restart opencursor)"
echo "    Logs:      journalctl -u opencursor -f"
echo "    Uninstall: curl -fsSL https://raw.githubusercontent.com/$REPO/main/scripts/install-server.sh | sudo bash -s -- --uninstall"
echo
echo "    The server speaks plain HTTP on every interface, and anyone with the token can run commands as '$SERVICE_USER'."
echo "    Open port $PORT only to people you trust, or put it behind a VPN or an HTTPS reverse proxy."
[ -z "$NEW_TOKEN" ] || echo "    (Save the token now; it is also stored in $CONFIG.)"
