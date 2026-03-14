#!/bin/bash
echo "Resetting Privacy Permissions for Memorium..."

# Reset Accessibility
echo "Resetting Accessibility..."
tccutil reset Accessibility com.memorium.gui || echo "Accessibility reset failed (might not be present)"

# Reset Input Monitoring
echo "Resetting Input Monitoring..."
tccutil reset InputMonitoring com.memorium.gui || echo "Input Monitoring reset failed (might not be present)"

# Reset Screen Capture
echo "Resetting ScreenCapture..."
tccutil reset ScreenCapture com.memorium.gui || echo "ScreenCapture reset failed (might not be present)"

echo "Done. Please run ./finish_setup.sh to rebuild and launch cleanly."
