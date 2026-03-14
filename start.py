#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import os
import signal
import subprocess
import sys
import time
import urllib.request
from pathlib import Path


ROOT = Path(__file__).resolve().parent
BACKEND_DIR = ROOT / "memorium_tauri" / "backend"
CLIENT_DIR = ROOT / "client"
GUI_DIR = ROOT / "memorium_tauri" / "gui"
STATE_DIR = ROOT / ".memorium"
VENV_DIR = STATE_DIR / "venv"
REQ_HASH_FILE = STATE_DIR / ".requirements.sha256"
ENV_FILE = ROOT / ".env"
DEFAULT_PORT = int(os.environ.get("MEMORIUM_PORT", "8765"))


def load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for raw_line in path.read_text().splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip("\"'"))


def run(cmd: list[str], cwd: Path | None = None, env: dict[str, str] | None = None) -> None:
    subprocess.run(cmd, cwd=cwd, env=env, check=True)


def file_sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def pick_python() -> str:
    candidates = ["python3.12", "python3.11", "python3.10", sys.executable, "python3"]
    seen: set[str] = set()
    for candidate in candidates:
        if candidate in seen:
            continue
        seen.add(candidate)
        try:
            completed = subprocess.run(
                [candidate, "-c", "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}')"],
                capture_output=True,
                check=True,
                text=True,
            )
        except Exception:
            continue
        version = completed.stdout.strip()
        if version >= "3.10":
            return candidate
    raise RuntimeError("No compatible Python interpreter found. Install Python 3.10 or newer.")


def ensure_venv() -> Path:
    python_bin = VENV_DIR / "bin" / "python"
    requirements_path = BACKEND_DIR / "requirements.txt"
    if not python_bin.exists():
        STATE_DIR.mkdir(parents=True, exist_ok=True)
        run([pick_python(), "-m", "venv", str(VENV_DIR)])
        run([str(python_bin), "-m", "pip", "install", "--upgrade", "pip"])
    current_hash = file_sha256(requirements_path)
    if not REQ_HASH_FILE.exists() or REQ_HASH_FILE.read_text().strip() != current_hash:
        run([str(python_bin), "-m", "pip", "install", "-r", str(requirements_path)])
        REQ_HASH_FILE.write_text(current_hash)
    return python_bin


def ensure_node_deps(directory: Path) -> None:
    node_modules = directory / "node_modules"
    if node_modules.exists():
        return
    run(["npm", "install"], cwd=directory)


def wait_for_health(port: int, timeout_s: float = 120.0) -> None:
    deadline = time.time() + timeout_s
    url = f"http://127.0.0.1:{port}/health"
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=2) as response:
                if response.status == 200:
                    return
        except Exception:
            time.sleep(1)
    raise RuntimeError(f"Backend did not become healthy on {url} within {timeout_s:.0f}s")


def build_env(port: int) -> dict[str, str]:
    env = os.environ.copy()
    gemini_key = env.get("GEMINI_API_KEY", "")
    env["MEMORIUM_SKIP_AUTO_INSTALL"] = "1"
    env["MEMORIUM_PORT"] = str(port)
    env["VITE_API_BASE"] = env.get("VITE_API_BASE", f"http://127.0.0.1:{port}")
    if gemini_key:
        env.setdefault("VITE_GEMINI_API_KEY", gemini_key)
    return env


def spawn_backend(python_bin: Path, port: int, env: dict[str, str]) -> subprocess.Popen[str]:
    command = [
        str(python_bin),
        str(BACKEND_DIR / "space_clip.py"),
        "--port",
        str(port),
    ]
    return subprocess.Popen(command, cwd=ROOT, env=env)


def main() -> int:
    parser = argparse.ArgumentParser(description="Start Memorium with a single command.")
    parser.add_argument("--desktop", action="store_true", help="Launch the Tauri desktop shell instead of the web client.")
    parser.add_argument("--build-only", action="store_true", help="Install dependencies and verify build commands without starting the app.")
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    args = parser.parse_args()

    load_dotenv(ENV_FILE)
    env = build_env(args.port)

    python_bin = ensure_venv()
    ensure_node_deps(CLIENT_DIR)
    if args.desktop or args.build_only:
        ensure_node_deps(GUI_DIR)

    if args.build_only:
        run(["npm", "run", "build"], cwd=CLIENT_DIR, env=env)
        run(["npm", "run", "build"], cwd=GUI_DIR, env=env)
        return 0

    backend = spawn_backend(python_bin, args.port, env)
    try:
        wait_for_health(args.port)
        frontend_dir = GUI_DIR if args.desktop else CLIENT_DIR
        frontend_cmd = ["npm", "run", "dev"] if args.desktop else ["npm", "start"]
        frontend = subprocess.Popen(frontend_cmd, cwd=frontend_dir, env=env)
        try:
            try:
                return frontend.wait()
            except KeyboardInterrupt:
                return 0
        finally:
            if frontend.poll() is None:
                frontend.terminate()
    finally:
        if backend.poll() is None:
            backend.send_signal(signal.SIGTERM)
            try:
                backend.wait(timeout=10)
            except subprocess.TimeoutExpired:
                backend.kill()
                backend.wait()


if __name__ == "__main__":
    raise SystemExit(main())
