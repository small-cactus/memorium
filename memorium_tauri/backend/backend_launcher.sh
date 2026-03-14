#!/bin/bash
set -euo pipefail

# Memorium backend launcher (Tauri sidecar)
# - Copies bundled backend files into Application Support (writable)
# - Creates/repairs a venv
# - Installs/updates deps from requirements.txt
# - Streams bootstrap logs to stdout (for the GUI) and to a log file

APP_SUPPORT_DIR="$HOME/Library/Application Support/Memorium"
VENV_DIR="$APP_SUPPORT_DIR/venv"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

mkdir -p "$APP_SUPPORT_DIR"

# When launched from a bundled .app, PATH is often minimal and may not include Homebrew.
export PATH="/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/local/sbin:$PATH"

# Choose log directory
LOG_DIR="${MEMORIUM_LOG_DIR:-$HOME}"
mkdir -p "$LOG_DIR"
LOG_FILE="$LOG_DIR/memorium_launcher.log"

# Tee all output to file AND to stdout (so the Tauri app can display it).
exec > >(tee -a "$LOG_FILE") 2>&1

echo "[Launcher] Starting Memorium Backend Launcher at $(date)"
echo "[Launcher] Script directory: $SCRIPT_DIR"
echo "[Launcher] Log file: $LOG_FILE"

_run_prefixed() {
  local prefix="$1"; shift
  "$@" 2>&1 | while IFS= read -r line; do
    echo "[$prefix] $line"
  done
}

_sha256_file() {
  local path="$1"
  if command -v shasum &> /dev/null; then
    shasum -a 256 "$path" | awk '{print $1}'
    return 0
  fi
  if command -v sha256sum &> /dev/null; then
    sha256sum "$path" | awk '{print $1}'
    return 0
  fi
  if command -v openssl &> /dev/null; then
    openssl dgst -sha256 "$path" | awk '{print $2}'
    return 0
  fi
  return 1
}

_resolve_file() {
  local filename="$1"; shift
  for dir in "$@"; do
    if [ -f "$dir/$filename" ]; then
      echo "$dir/$filename"
      return 0
    fi
  done
  return 1
}

# Candidate dirs to locate bundled resources (dev + bundled .app)
RESOURCE_DIRS=()
if [ -n "${MEMORIUM_RESOURCE_DIR:-}" ]; then
  RESOURCE_DIRS+=("$MEMORIUM_RESOURCE_DIR" "$MEMORIUM_RESOURCE_DIR/bin")
fi
RESOURCE_DIRS+=(
  "$SCRIPT_DIR"
  "$SCRIPT_DIR/../Resources"
  "$SCRIPT_DIR/../Resources/bin"
)

# Locate backend assets
PY_SRC="$(_resolve_file "space_clip.py" "${RESOURCE_DIRS[@]}" || true)"
REQ_SRC="$(_resolve_file "requirements.txt" "${RESOURCE_DIRS[@]}" || true)"
LABELS_SRC="$(_resolve_file "labels.txt" "${RESOURCE_DIRS[@]}" || true)"

# Fallback to cached copies in Application Support (helps recovery if bundling is missing files)
[ -z "$PY_SRC" ] && [ -f "$APP_SUPPORT_DIR/space_clip.py" ] && PY_SRC="$APP_SUPPORT_DIR/space_clip.py"
[ -z "$REQ_SRC" ] && [ -f "$APP_SUPPORT_DIR/requirements.txt" ] && REQ_SRC="$APP_SUPPORT_DIR/requirements.txt"
[ -z "$LABELS_SRC" ] && [ -f "$APP_SUPPORT_DIR/labels.txt" ] && LABELS_SRC="$APP_SUPPORT_DIR/labels.txt"

if [ -z "$PY_SRC" ] || [ -z "$REQ_SRC" ] || [ -z "$LABELS_SRC" ]; then
  echo "[BOOTSTRAP_ERROR] Missing bundled backend files."
  echo "[BOOTSTRAP_ERROR] Looked in: ${RESOURCE_DIRS[*]}"
  echo "[BOOTSTRAP_ERROR] Need: space_clip.py, requirements.txt, labels.txt"
  echo "[BOOTSTRAP_ERROR] Tip: ensure these are included in Tauri bundle resources."
  exit 1
fi

echo "[BOOTSTRAP_INFO] Backend assets:"
echo "[BOOTSTRAP_INFO] - Python: $PY_SRC"
echo "[BOOTSTRAP_INFO] - Requirements: $REQ_SRC"
echo "[BOOTSTRAP_INFO] - Labels: $LABELS_SRC"

echo "[BOOTSTRAP_STATUS] Preparing writable backend directory..."
cp -f "$PY_SRC" "$APP_SUPPORT_DIR/space_clip.py"
cp -f "$REQ_SRC" "$APP_SUPPORT_DIR/requirements.txt"
cp -f "$LABELS_SRC" "$APP_SUPPORT_DIR/labels.txt"

# Pick a Python with good wheel availability for ML deps.
# Prefer 3.12/3.11/3.10 over 3.13+ to avoid "no matching distribution" surprises.
PYTHON_CMD="${MEMORIUM_PYTHON:-}"
if [ -z "$PYTHON_CMD" ]; then
  for cand in python3.12 python3.11 python3.10 python3; do
    if command -v "$cand" &> /dev/null; then
      PYTHON_CMD="$cand"
      break
    fi
  done
fi

if [ -z "$PYTHON_CMD" ]; then
  echo "[BOOTSTRAP_ERROR] No Python interpreter found (tried python3.12/3.11/3.10/python3)."
  exit 1
fi

echo "[BOOTSTRAP_INFO] Using $($PYTHON_CMD --version)"
PYTHON_MM="$("$PYTHON_CMD" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"

MIN_MM="3.10"
if [ "$(printf '%s\n' "$MIN_MM" "$PYTHON_MM" | sort -V | head -n 1)" != "$MIN_MM" ]; then
  echo "[BOOTSTRAP_ERROR] Python $PYTHON_MM is too old. Please install Python >= $MIN_MM."
  exit 1
fi

# Check or Create Virtual Environment (recreate if the Python version changed).
NEED_VENV_RECREATE="0"
if [ ! -x "$VENV_DIR/bin/python" ]; then
  NEED_VENV_RECREATE="1"
else
  VENV_MM="$("$VENV_DIR/bin/python" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
  if [ "$VENV_MM" != "$PYTHON_MM" ]; then
    NEED_VENV_RECREATE="1"
  fi
fi

if [ "$NEED_VENV_RECREATE" = "1" ]; then
  echo "[BOOTSTRAP_STATUS] Initializing Memorium Environment..."
  echo "[BOOTSTRAP_INFO] Creating virtual environment at $VENV_DIR..."
  rm -rf "$VENV_DIR"
  "$PYTHON_CMD" -m venv "$VENV_DIR"

  echo "[BOOTSTRAP_STATUS] Installing Core Libraries (this may take a minute)..."
  if ! _run_prefixed "BOOTSTRAP_PIP" "$VENV_DIR/bin/python" -m pip install --upgrade pip; then
    echo "[BOOTSTRAP_ERROR] Failed to upgrade pip."
    exit 1
  fi
else
  echo "[BOOTSTRAP_INFO] Environment found."
fi

# Only run `pip install -r` when requirements change (or when the venv was recreated).
REQ_HASH_FILE="$APP_SUPPORT_DIR/.requirements.sha256"
REQ_HASH="$(_sha256_file "$APP_SUPPORT_DIR/requirements.txt" || true)"
NEED_PIP_INSTALL="1"
if [ "$NEED_VENV_RECREATE" != "1" ] && [ -n "$REQ_HASH" ] && [ -f "$REQ_HASH_FILE" ]; then
  if [ "$(cat "$REQ_HASH_FILE")" = "$REQ_HASH" ]; then
    NEED_PIP_INSTALL="0"
  fi
fi

# If the backend is already running (e.g. another app instance or a previous crash),
# don't try to start a second one (would fail with "Address already in use").
PORT="${MEMORIUM_PORT:-8765}"
if "$PYTHON_CMD" - "$PORT" <<'PY'
import json
import socket
import sys
import urllib.request

port = int(sys.argv[1])
timeout_s = 0.25

s = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
s.settimeout(timeout_s)
try:
  s.connect(("127.0.0.1", port))
except OSError:
  # Nothing listening: proceed with startup
  raise SystemExit(1)
finally:
  try:
    s.close()
  except Exception:
    pass

try:
  with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=timeout_s) as r:
    body = r.read(256).decode("utf-8", errors="replace")
    if r.status == 200:
      try:
        payload = json.loads(body)
      except Exception:
        payload = {}
      if payload.get("status") == "ok":
        raise SystemExit(0)
except Exception:
  pass

# Something is listening but it's not our backend health endpoint.
raise SystemExit(2)
PY
then
  echo "[BOOTSTRAP_SUCCESS] Backend already running on port $PORT."
  exit 0
else
  check_rc=$?
  if [ "$check_rc" -eq 2 ]; then
    echo "[BOOTSTRAP_ERROR] Port $PORT is already in use by another process."
    echo "[BOOTSTRAP_ERROR] Close the other app/process using it and try again."
    exit 1
  fi
fi

# Install / Update requirements when needed
if [ "$NEED_PIP_INSTALL" = "1" ]; then
  echo "[BOOTSTRAP_STATUS] Checking dependencies..."
  if ! _run_prefixed "BOOTSTRAP_PIP" "$VENV_DIR/bin/python" -m pip install --progress-bar on -r "$APP_SUPPORT_DIR/requirements.txt"; then
    echo "[BOOTSTRAP_ERROR] pip install failed."
    exit 1
  fi
  if [ -n "$REQ_HASH" ]; then
    echo "$REQ_HASH" > "$REQ_HASH_FILE"
  else
    rm -f "$REQ_HASH_FILE" || true
  fi
else
  echo "[BOOTSTRAP_INFO] Dependencies up-to-date."
fi

# Run the backend (HTTP server should bind to localhost:8765)
echo "[BOOTSTRAP_SUCCESS] Launching Backend..."
export PYTHONUNBUFFERED=1
export HF_HUB_DISABLE_PROGRESS_BARS=0
export MEMORIUM_SKIP_AUTO_INSTALL=1
cd "$APP_SUPPORT_DIR"
exec "$VENV_DIR/bin/python" "space_clip.py"
