#!/usr/bin/env python3
"""
Generate massive, tiered, visually-anchored desktop labels for MacOS.
Uses Gemini 2.5 Flash-Lite to mine apps and generate "Visual Permutations".

Strategy:
1. Mine Top MacOS Apps (Tier 0: Native, Tier 1: Popular, Tier 2: Creative/Dev).
2. For each App, generate 4-Quadrant Visual Matrix:
   - Light Mode + Empty/Startup
   - Light Mode + Busy/Activity
   - Dark Mode + Empty/Startup
   - Dark Mode + Busy/Activity
3. Enforce "Visual Anchors" (sidebar, toolbar, grid) in every label.
4. Output specific, mid-level, and vague labels.
"""

from __future__ import annotations

import argparse
import asyncio
import collections
import json
import os
import subprocess
import sys
import textwrap
import time
from pathlib import Path
from typing import List, Set, Dict

# --- Rate Limiter ---
class RateLimiter:
    """Sliding window rate limiter for API calls."""
    def __init__(self, max_calls: int, per_seconds: float) -> None:
        self.max_calls = max_calls
        self.per_seconds = per_seconds
        self.call_times = collections.deque()
        self._lock = asyncio.Lock()

    async def acquire(self) -> None:
        async with self._lock:
            now = time.monotonic()
            while self.call_times and now - self.call_times[0] >= self.per_seconds:
                self.call_times.popleft()
            if len(self.call_times) < self.max_calls:
                self.call_times.append(now)
                return
            wait_for = self.per_seconds - (now - self.call_times[0])
        await asyncio.sleep(wait_for)

# --- Gemini Setup ---
def ensure_genai():
    try:
        import google.generativeai as genai
        return genai
    except ImportError:
        print("Installing google-generativeai...", file=sys.stderr)
        subprocess.check_call([sys.executable, "-m", "pip", "install", "google-generativeai"])
        import google.generativeai as genai
        return genai

# --- Prompts ---

MINING_PROMPT = """
List 50 distinct MacOS applications that fit the category: "{category}".
Output ONLY a simple comma-separated list of app names.
Do not number them.
Example: Safari, Preview, Xcode, Terminal
"""

MATRIX_PROMPT = """
You are a "Visual Describer" for CLIP. Your job is to describe the VISUAL APPEARANCE of the browser/app window for "{app_name}" on MacOS.
We need coverage for the "{quadrant}" state.

Rules:
1. Output exactly {count} distinct, one-line descriptions.
2. Start every line with "- ".
3. STRICTLY describe visible UI elements (e.g., "sidebar", "toolbar", "hex grid", "timeline", "code pane").
4. {mode_instruction}
5. {state_instruction}
6. NO generic "blank page" labels unless you describe the window frame around it.
7. Focus on global patterns CLIP can see (colors, layout blocks, contrasts).

Example Output:
- A dark VS Code window with a bright red error stack trace in the bottom terminal panel.
- A VS Code interface split vertically between a code editor and a file tree sidebar.
"""

# --- Categories for Mining ---
CATEGORIES = [
    "Built-in MacOS Utilities & Apps",
    "Top Productivity & Office Apps",
    "Software Development & IDEs",
    "Creative Tools (Design, Video, Audio)",
    "Communication & Messaging Apps",
    "Browsers & Web Tools",
    "System Utilities & Menu Bar Apps"
]

class LabelGenerator:
    def __init__(self, api_key: str, model_name: str, concurrency: int, rpm: int):
        self.genai = ensure_genai()
        self.genai.configure(api_key=api_key)
        self.model_name = model_name
        self.limiter = RateLimiter(max_calls=rpm, per_seconds=60.0)
        self.sem = asyncio.Semaphore(concurrency)
        self.apps: Set[str] = set()
        self.labels: Set[str] = set()

    async def call_gemini(self, prompt: str, max_tokens: int = 1024) -> str:
        async with self.sem:
            await self.limiter.acquire()
            model = self.genai.GenerativeModel(self.model_name)
            try:
                response = await asyncio.to_thread(
                    model.generate_content,
                    prompt,
                    generation_config={"temperature": 0.7, "max_output_tokens": max_tokens}
                )
                return response.text or ""
            except Exception as e:
                print(f"Error calling Gemini: {e}", file=sys.stderr)
                return ""

    async def mine_apps(self):
        print("Mining MacOS apps...")
        tasks = []
        for cat in CATEGORIES:
            tasks.append(self.call_gemini(MINING_PROMPT.format(category=cat)))
        
        results = await asyncio.gather(*tasks)
        for res in results:
            for part in res.replace("\n", ",").split(","):
                clean = part.strip().strip("-").strip()
                if clean and len(clean) < 40:
                    self.apps.add(clean)
        
        # Add manual must-haves
        must_haves = ["Finder", "Safari", "System Settings", "Terminal", "Preview", "Xcode", "VS Code", "Slack", "Discord", "Spotify", "Notes", "Messages", "Mail", "Calendar"]
        self.apps.update(must_haves)
        print(f"Discovered {len(self.apps)} apps.")

    async def generate_matrix_for_app(self, app: str):
        quadrants = [
            ("Light Mode, Empty/Startup", "Assume Light Mode theme.", "Describe the app in an empty, startup, or 'new file' state."),
            ("Light Mode, Active/Busy", "Assume Light Mode theme.", "Describe the app actively being used, full of content, text, or media."),
            ("Dark Mode, Empty/Startup", "Assume Dark Mode theme.", "Describe the app in an empty, startup, or 'new file' state."),
            ("Dark Mode, Active/Busy", "Assume Dark Mode theme.", "Describe the app actively being used, full of content, text, or media.")
        ]
        
        tasks = []
        for q_name, mode_instr, state_instr in quadrants:
            prompt = MATRIX_PROMPT.format(
                app_name=app,
                quadrant=q_name,
                count=8,  # Generate 8 variations per quadrant
                mode_instruction=mode_instr,
                state_instruction=state_instr
            )
            tasks.append(self.call_gemini(prompt))
        
        results = await asyncio.gather(*tasks)
        for res in results:
            for line in res.splitlines():
                line = line.strip()
                if line.startswith("- "):
                    lbl = line[2:].strip()
                    if 10 < len(lbl) < 200:
                        self.labels.add(lbl)

    async def run_generation(self):
        # 1. Mine Apps
        if not self.apps:
            await self.mine_apps()
        
        # 2. Generate Matrix
        print(f"Generating Visual Matrix for {len(self.apps)} apps...")
        tasks = [self.generate_matrix_for_app(app) for app in self.apps]
        
        # Batch to show progress
        batch_size = 50
        for i in range(0, len(tasks), batch_size):
            batch = tasks[i : i + batch_size]
            await asyncio.gather(*batch)
            print(f"Processed {min(i + batch_size, len(tasks))}/{len(tasks)} apps. Total labels: {len(self.labels)}")

def main():
    parser = argparse.ArgumentParser(description="Generate Visual Matrix Labels")
    parser.add_argument("--api-key", default=os.environ.get("GEMINI_API_KEY"))
    parser.add_argument("--model", default="gemini-2.5-flash-lite")
    parser.add_argument("--rpm", type=int, default=3800)
    parser.add_argument("--concurrency", type=int, default=40)
    parser.add_argument("--output", type=Path, default="labels.txt")
    args = parser.parse_args()

    if not args.api_key:
        sys.exit("API Key required.")

    gen = LabelGenerator(args.api_key, args.model, args.concurrency, args.rpm)
    
    try:
        asyncio.run(gen.run_generation())
    except KeyboardInterrupt:
        print("\nInterrupted. Saving current progress...")
    
    # Save
    args.output.write_text("\n".join(sorted(list(gen.labels))), encoding="utf-8")
    print(f"Done. Saved {len(gen.labels)} labels to {args.output}")

if __name__ == "__main__":
    main()
