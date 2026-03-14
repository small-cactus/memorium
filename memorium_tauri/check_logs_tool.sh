#!/bin/bash
LOG_1="/Users/anthonyh/Library/Logs/com.memorium.gui/memorium_launcher.log"
LOG_2="/Users/anthonyh/Library/Application Support/Memorium/memorium_launcher.log"

echo "Checking $LOG_1..."
if [ -f "$LOG_1" ]; then
  echo "Found log at $LOG_1:"
  tail -n 50 "$LOG_1"
else
  echo "Not found."
fi

echo "---------------------------------------------------"

echo "Checking $LOG_2..."
if [ -f "$LOG_2" ]; then
  echo "Found log at $LOG_2:"
  tail -n 50 "$LOG_2"
else
  echo "Not found."
fi
