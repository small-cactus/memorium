#!/bin/bash
set -e

# --- DEPLOYMENT PIVOT: Intelligent Rebuild & Packaging ---
# This script intelligently decides whether to rebuild the backend (PyInstaller)
# or the frontend/Tauri app (Cargo/Vite) based on source changes.

TARGET_TRIPLE="aarch64-apple-darwin" # Assuming ARM Mac for now
APP_PATH="gui/src-tauri/target/release/bundle/macos/memorium.app"

# 0. --- CLEANUP STALE BUNDLES ---
# IMPORTANT: Do NOT remove release bundle resources here, as that would break
# the "build up to date" check and leave the app without space_clip.py.
# Only clean debug builds and Application Support cache.
echo "Cleaning stale debug builds..."
if [ -d "gui/src-tauri/target/debug/bundle" ]; then
    echo "  Removing: gui/src-tauri/target/debug/bundle"
    rm -rf "gui/src-tauri/target/debug/bundle"
fi

# Also clean Application Support cached backend (launcher copies files there at runtime)
# This ensures the launcher will copy fresh files from the bundle on next run
echo "Cleaning cached runtime files..."
CACHED_APP_SUPPORT="$HOME/Library/Application Support/Memorium"
if [ -e "$CACHED_APP_SUPPORT/space_clip.py" ]; then
    echo "  Removing cached: $CACHED_APP_SUPPORT/space_clip.py"
    rm -f "$CACHED_APP_SUPPORT/space_clip.py"
fi
if [ -e "$CACHED_APP_SUPPORT/requirements.txt" ]; then
    echo "  Removing cached: $CACHED_APP_SUPPORT/requirements.txt"
    rm -f "$CACHED_APP_SUPPORT/requirements.txt"
fi

# Remove old app from /Applications to avoid duplicate permission entries
if [ -d "/Applications/memorium.app" ]; then
    echo "  Removing old: /Applications/memorium.app"
    rm -rf "/Applications/memorium.app"
fi


# 1. --- BACKEND BUILD CHECK ---
# Disabled: We are switching to a script-based sidecar (backend_launcher.sh).
# echo "Checking backend..."
# REBUILD_BACKEND=false
# BACKEND_BIN="backend/dist/space_clip"
# BACKEND_SRC="backend/space_clip.py"
# 
# if [ ! -f "$BACKEND_BIN" ]; then
#     echo "No backend binary found."
#     REBUILD_BACKEND=true
# elif [ "$BACKEND_SRC" -nt "$BACKEND_BIN" ]; then
#     echo "Backend source changed ($BACKEND_SRC is newer than $BACKEND_BIN)."
#     REBUILD_BACKEND=true
# fi
# 
# if [ "$REBUILD_BACKEND" = true ]; then
#     echo "Rebuilding backend binary for final build..."
#     cd backend
#     ./build_backend.sh
#     cd ..
# else
#     echo "Backend binary is up to date."
# fi

# 2. --- PREPARE BINARIES DIR ---
mkdir -p gui/src-tauri/bin

# Copy Resources (needed for both source-mode and binary-mode for now)
cp backend/space_clip.py gui/src-tauri/bin/space_clip.py
cp backend/requirements.txt gui/src-tauri/bin/requirements.txt
cp backend/labels.txt gui/src-tauri/bin/labels.txt

# Deciding whether to use the binary or the launcher script
# Force Launcher Script
echo "Using launcher script (backend_launcher.sh)..."
cp backend/backend_launcher.sh gui/src-tauri/bin/space_clip
cp backend/backend_launcher.sh gui/src-tauri/bin/space_clip-$TARGET_TRIPLE

chmod +x gui/src-tauri/bin/space_clip-$TARGET_TRIPLE
chmod +x gui/src-tauri/bin/space_clip

# 3. --- TAURI BUILD CHECK ---
echo "Checking if app rebuild is needed..."
NEEDS_APP_BUILD=false

if [ ! -d "$APP_PATH" ]; then
    NEEDS_APP_BUILD=true
else
    # Check if any source file in:
    # - frontend (gui/src)
    # - rust core (gui/src-tauri/src)
    # - backend scripts (backend/*.py, backend/*.sh)
    # - backend binaries (backend/dist/*)
    # is newer than the app
    CHANGES=$(find gui/src gui/src-tauri/src backend/space_clip.py backend/dist/space_clip -type f -newer "$APP_PATH" 2>/dev/null | wc -l)
    if [ "$CHANGES" -gt 0 ]; then
        echo "Detected $CHANGES changed files in sources or backend binaries."
        NEEDS_APP_BUILD=true
    fi
fi

if [ "$NEEDS_APP_BUILD" = true ]; then
    # --- AUTO-INCREMENT BUILD NUMBER ---
    echo "Incrementing Build Number..."
    python3 -c "
import json
import os

config_path = 'gui/src-tauri/tauri.conf.json'
if os.path.exists(config_path):
    with open(config_path, 'r') as f:
        data = json.load(f)
    
    version = data.get('version', '0.0.0')
    if '+' in version:
        base, build = version.split('+', 1)
        new_build = int(build) + 1
    else:
        base = version
        new_build = 1
    
    new_version = f'{base}+{new_build}'
    data['version'] = new_version
    
    with open(config_path, 'w') as f:
        json.dump(data, f, indent=2)
    
    print(f'Bumped version to {new_version}')
"

    echo "Building Tauri App..."
    cd gui
    npm run tauri build
    cd ..
    
    # 3.5 --- RE-SIGN WITH CORRECT BUNDLE IDENTIFIER ---
    # Tauri's adhoc signing uses a dynamic hash instead of the bundle identifier.
    # Re-sign to use com.memorium.gui so macOS permissions are consistent across rebuilds.
    echo "Re-signing app with correct bundle identifier..."
    codesign --force --deep --sign - --identifier "com.memorium.gui" "$APP_PATH"
    echo "Packaging Complete!"
else
    echo "App build is up to date. Skipping Tauri build."
fi

# 4. --- DEPLOYMENT ---
# Copy to /Applications and reset TCC permissions to ensure clean permission state
sleep 1
if [ -d "$APP_PATH" ]; then
    echo "Copying Memorium.app to /Applications..."
    rm -rf /Applications/memorium.app 2>/dev/null
    cp -R "$APP_PATH" /Applications/
    echo "Copied to /Applications/memorium.app"
    
    # Reset ALL TCC permissions so only the new app is registered
    # Using 'All' is more effective than individual service resets for clearing duplicates
    echo "Resetting macOS privacy permissions..."
    tccutil reset All com.memorium.gui 2>/dev/null || true
    echo "Permissions reset. You'll need to re-grant permissions on first launch."
else
    echo "App bundle not found at $APP_PATH; skipping copy."
fi
