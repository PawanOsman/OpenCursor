#!/bin/sh
# Starts OpenCursor in server mode on a machine without a display (see "Server mode" in apps/desktop/README.md).
# Usage: opencursor-server.sh [--port N] [--host H] [--tunnel] [--config FILE] ...
# OPENCURSOR_BIN points at the opencursor executable (default: "opencursor" on PATH, then next to this script's parent folder).
set -e
bin="${OPENCURSOR_BIN:-}"
if [ -z "$bin" ]; then
  if command -v opencursor >/dev/null 2>&1; then bin="$(command -v opencursor)"
  else bin="$(dirname "$0")/../opencursor"; fi
fi
if [ ! -x "$bin" ]; then echo "opencursor executable not found; set OPENCURSOR_BIN" >&2; exit 127; fi
extra=""
if [ -z "${DISPLAY:-}" ] && [ -z "${WAYLAND_DISPLAY:-}" ]; then
  # No screen: Chromium's headless backend needs neither X nor Wayland.
  extra="--ozone-platform=headless --disable-gpu"
fi
case " $* " in *" --server "*) ;; *) set -- --server "$@";; esac
# shellcheck disable=SC2086
exec "$bin" $extra "$@"
