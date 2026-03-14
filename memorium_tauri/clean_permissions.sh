#!/bin/bash
set -e

echo "⚠️  WARNING: This will reset permissions for Memorium and restart the Dock/Finder."
echo "Ideally close any open Memorium instances first."

# 1. Reset TCC Permissions
echo "Resetting TCC (Privacy) permissions..."
tccutil reset ScreenCapture com.memorium.gui || true
tccutil reset ListenEvent com.memorium.gui || true
tccutil reset Accessibility com.memorium.gui || true
tccutil reset Microphone com.memorium.gui || true

# 2. Reset Launch Services (Source of "Duplicate Apps" in Lists)
echo "Resetting Launch Services Database..."
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -kill -r -domain local -domain system -domain user || true

# 3. Clear Icon Cache (Source of "Old Icon")
echo "Clearing Icon Caches..."
sudo rm -rf /Library/Caches/com.apple.iconservices.store || true
rm -rf ~/Library/Caches/com.apple.iconservices.store || true
rm -rf ~/Library/Caches/com.apple.dock.iconcache || true

# 4. Remove unwanted copies
echo "Removing /Applications/memorium.app (Development Cleanup)..."
rm -rf /Applications/memorium.app

# 5. Restart UI components to pick up changes
echo "Restarting Dock and Finder..."
killall Dock || true
killall Finder || true

echo "✅ Cleanup Complete. Please rebuild and run Memorium from the build directory."
