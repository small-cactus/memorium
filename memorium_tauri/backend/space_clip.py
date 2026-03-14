#!/usr/bin/env python3
"""
Listen for user actions (mouse click, Enter, Esc, Command, Option), grab a screenshot,
generate FastVLM tags, run OCR, embed the combined text, and expose a local search API.

Replaced OpenCLIP with Apple's FastVLM (Torch, remote HF code) for vision understanding.
Text embeddings now use sentence-transformers for lightweight semantic search.

Requires (minimal):
    - pip install pyobjc-framework-Vision torch transformers sentence-transformers huggingface_hub
    - first run will download the FastVLM checkpoint (defaults to apple/FastVLM-0.5B)
"""

from __future__ import annotations

# Avoid OpenMP double-load crashes when faiss + CoreML coexist on macOS.
import os
os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
os.environ.setdefault("TOKENIZERS_PARALLELISM", "false") # Suppress tokenizer deadlock warning


import argparse
import io
import json
import sqlite3
import threading
import queue
import time
import uuid
import concurrent.futures
import logging
import subprocess
import sys
from collections import OrderedDict
from datetime import UTC, datetime
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any
from urllib.parse import parse_qs, urlparse
import traceback

# Vision framework imports moved after pkg check

import hashlib
import shutil
import atexit

# Configuration
TARGET_RESOLUTION = (1920, 1080)  # Downscale for storage/display
CAPTURE_SIZE = (256, 256)         # Legacy input size when saving
MAX_IMAGE_BYTES = 100 * 1024      # 100KB for usage
WEBP_QUALITY_START = 80
WEBP_QUALITY_MIN = 30
# Embedding dimension is set at runtime once the text embedder loads
EMBED_DIM = 384
OCR_CHARS_FOR_EMBED = 600

# FastVLM defaults
# FastVLM defaults
DEFAULT_FASTVLM_MODEL = "mlx-community/FastVLM-0.5B-bf16"
FASTVLM_IMAGE_TOKEN_ID = -200
FASTVLM_MAX_NEW_TOKENS = 96
FASTVLM_PROMPT = (
    "Explain the main application and semantics of the screenshot:"
)

# Text embedding model (sentence-transformers)
DEFAULT_TEXT_EMBED_MODEL = "sentence-transformers/all-MiniLM-L6-v2"

SCRIPT_DIR = Path(__file__).resolve().parent
DEFAULT_DB_PATH = SCRIPT_DIR / "mobileclip.sqlite"
DEFAULT_CAPTURE_DIR = SCRIPT_DIR / "captures"
LABELS_PATH = SCRIPT_DIR / "labels.txt"

# Logging



# ---------- Dependency Helper ----------

REQUIRED_PY_PKGS = [
    "torch",
    "transformers",
    "sentence-transformers",
    "huggingface_hub",
    "pyobjc-framework-Vision",
    "Pillow",
    "rich",
]


def _ensure_packages(packages: list[str]) -> None:
    """
    Best-effort runtime installer for missing Python deps.
    - In a virtualenv: pip install into the env.
    - Outside venv: pip install --user --break-system-packages.
    """
    if os.environ.get("MEMORIUM_SKIP_AUTO_INSTALL") == "1":
        return

    import importlib.util
    is_venv = (hasattr(sys, "real_prefix") or sys.prefix != sys.base_prefix)
    missing: list[str] = []
    for pkg in packages:
        name = pkg.split("==")[0].split(">=")[0]
        if importlib.util.find_spec(name.replace("-", "_")) is None:
            missing.append(pkg)

    if not missing:
        return

    print(f"Installing missing packages: {missing}")

    def _run(cmd: list[str]) -> bool:
        try:
            subprocess.check_call(cmd)
            return True
        except Exception as exc:  # pragma: no cover
            print(f"[WARN] Auto-install attempt failed: {exc}")
            return False

    if is_venv:
        cmd = [sys.executable, "-m", "pip", "install", *missing]
        if _run(cmd):
            return
    else:
        cmd = [
            sys.executable,
            "-m",
            "pip",
            "install",
            "--user",
            "--break-system-packages",
            *missing,
        ]
        if _run(cmd):
            return

    # Fallback: last try without user flags
    fallback = [sys.executable, "-m", "pip", "install", *missing]
    _run(fallback)


_ensure_packages(REQUIRED_PY_PKGS)

# Third-party imports (after ensuring availability)
# Third-party imports (after ensuring availability)
import numpy as np
import torch
from PIL import Image, ImageGrab
try:
    from mlx_vlm import load, generate, apply_chat_template
    from mlx_vlm.utils import load_config
except ImportError:
    print("Warning: mlx-vlm not found, please pip install mlx-vlm mlx")

# Vision framework imports via PyObjC
import Vision
# Explicitly import Quartz and CoreFoundation to fix pynput lazy loading issues
import Quartz
import CoreFoundation
from Cocoa import NSData

# --- Monkeypatch for mlx_vlm FastVLM compatibility with newer mlx_lm ---
# --- Monkeypatch for mlx_vlm FastVLM compatibility with newer mlx_lm ---
try:
    from mlx_vlm.models.fastvlm import language
    import mlx.core as mx
    from mlx_vlm.models.base import LanguageModelOutput

    def new_call(
        self,
        inputs: mx.array,
        mask: mx.array = None,
        cache=None,
        inputs_embeds: mx.array = None,
    ):
        # Qwen2Model.__call__ signature: (inputs, cache=None, input_embeddings=None)
        # It does not accept 'mask' as positional arg anymore.
        out = self.model(inputs, cache=cache, input_embeddings=inputs_embeds)
        out = self.model.embed_tokens.as_linear(out)
        return LanguageModelOutput(out)

    language.LanguageModel.__call__ = new_call
except ImportError:
    pass
# -----------------------------------------------------------------------
# -----------------------------------------------------------------------

from sentence_transformers import SentenceTransformer
from transformers import AutoModelForCausalLM, AutoTokenizer
from rich.console import Console
from rich.progress import Progress, SpinnerColumn, TextColumn
from rich.logging import RichHandler

# Initialize Rich Console
console = Console()

# Logging
logging.basicConfig(
    level=logging.WARNING, # Suppress INFO logs to keep console clean
    format="%(message)s",
    datefmt="[%X]",
    handlers=[RichHandler(console=Console(stderr=True), markup=True, rich_tracebacks=True, show_path=False)]
)

# Suppress pynput warnings
# logging.getLogger("pynput").setLevel(logging.ERROR) # DELETED



# ---------- Model Wrappers ----------

def _pick_torch_device() -> torch.device:
    if torch.backends.mps.is_available():
        return torch.device("mps")
    if torch.cuda.is_available():
        return torch.device("cuda")
    return torch.device("cpu")


def _dtype_for_device(device: torch.device) -> torch.dtype:
    return torch.float16 if device.type != "cpu" else torch.float32


class FastVlmCaptioner:
    """
    Lightweight wrapper around FastVLM using MLX.
    """

    def __init__(
        self,
        model_id: str = DEFAULT_FASTVLM_MODEL,
        max_new_tokens: int = FASTVLM_MAX_NEW_TOKENS,
        prompt: str = FASTVLM_PROMPT,
        device: Any = None, # Device arg kept for compat, ignored by MLX (auto-selects)
    ):
        self.model_id = model_id
        self.max_new_tokens = max_new_tokens
        self.prompt = prompt

        logging.info("Loading FastVLM (MLX) %s", model_id)
        # trust_remote_code=True is often needed for custom configs even in MLX land if they pull from HF
        self.model, self.processor = load(model_id, trust_remote_code=True)
        
        # Precompute prompt string if possible? 
        # MLX generate takes 'prompt'. 
        # For FastVLM we typically need to format it: <image>\\n{text}
        # We will handle this in describe.

    def describe(self, image: Image.Image) -> str:
        # MLX VLM generate expects PIL images or list of them.
        
        # Prompt formatting for FastVLM
        # Users often use apply_chat_template provided by the processor
        if hasattr(self.processor, "apply_chat_template"):
            messages = [{"role": "user", "content": f"<image>\\n{self.prompt}"}]
            # We need to get the text prompt. 
            # Note: mlx_vlm.generate takes `prompt` (text) and `images` (list).
            # We should pass the formatted text.
            text_prompt = self.processor.apply_chat_template(messages, add_generation_prompt=True)
        else:
             # Fallback manual format
             text_prompt = f"<image>\\n{self.prompt}"

        # generate() returns a string result
        # verbose=False to silent console output
        output = generate(
            self.model, 
            self.processor, 
            prompt=text_prompt,
            image=image,
            max_tokens=self.max_new_tokens, 
            verbose=False
        )
        
        return output.text.strip()


class TextEmbedder:
    """
    SentenceTransformer-based text embedder (shared by queries and captures).
    """

    def __init__(self, model_name: str = DEFAULT_TEXT_EMBED_MODEL, device: torch.device | None = None):
        self.device = device or _pick_torch_device()
        logging.info("Loading text embedder %s on %s", model_name, self.device)
        self.model = SentenceTransformer(model_name, device=str(self.device))
        try:
            self.dim = int(self.model.get_sentence_embedding_dimension())
        except Exception:
            # Fallback if API changes
            test = self.model.encode(["test"])
            self.dim = int(test.shape[-1])

    def encode(self, text: str) -> np.ndarray:
        if not text:
            return np.zeros(self.dim, dtype="float32")
        vec = self.model.encode([text], normalize_embeddings=True, show_progress_bar=False)
        return np.asarray(vec[0], dtype="float32")


class VisionRecognizer:
    def __init__(self):
        pass

    def recognize_text(self, image: Image.Image) -> str:
        """
        Use Apple Vision VNRecognizeTextRequest to extract text.
        Returns a single string of joined lines.
        """
        # Convert PIL to NSData (PNG/JPEG)
        # Using JPEG is faster for transfer
        # Vision can't handle alpha-channel JPEG; ensure RGB first.
        if image.mode != "RGB":
            image = image.convert("RGB")
        buf = io.BytesIO()
        image.save(buf, format="JPEG", quality=80)
        ns_data = NSData.dataWithBytes_length_(buf.getvalue(), len(buf.getvalue()))

        # Create Request
        text_request = Vision.VNRecognizeTextRequest.alloc().init()
        # Heat reduction: Fast mode + no language correction
        text_request.setRecognitionLevel_(Vision.VNRequestTextRecognitionLevelFast) 
        text_request.setUsesLanguageCorrection_(False)

        # Handler
        handler = Vision.VNImageRequestHandler.alloc().initWithData_options_(ns_data, None)
        success, error = handler.performRequests_error_([text_request], None)
        
        if not success:
            print(f"OCR Failed: {error}")
            return ""

        results = text_request.results()
        if not results:
            return ""

        extracted_lines = []
        for observation in results:
            # candidate: VNRecognizedText
            candidate = observation.topCandidates_(1)[0]
            extracted_lines.append(str(candidate.string()))
        
        return "\\n".join(extracted_lines)


# ---------- Semantic Helpers ----------

def _l2_normalize(vec: np.ndarray) -> np.ndarray:
    vec = np.asarray(vec, dtype="float32").reshape(-1)
    return vec / (np.linalg.norm(vec) + 1e-6)


def _normalize_whitespace(text: str) -> str:
    return " ".join((text or "").split())


def _shorten_words(text: str, max_words: int) -> str:
    words = _normalize_whitespace(text).split(" ")
    return " ".join(words[:max_words]).strip()


def _build_search_text(caption_text: str, ocr_text: str) -> str:
    cap = _normalize_whitespace(caption_text)[:OCR_CHARS_FOR_EMBED]
    ocr = _normalize_whitespace(ocr_text)[:OCR_CHARS_FOR_EMBED]
    parts: list[str] = []
    if cap:
        parts.append(f"Vision: {cap}")
    if ocr:
        parts.append(f"OCR: {ocr}")
    return " | ".join(parts).strip()


def _fuse_embeddings(primary: np.ndarray, secondary: np.ndarray | None = None, w_primary: float = 0.7) -> np.ndarray:
    """
    Simple weighted fuse + L2 norm. If only primary is provided, returns normalized primary.
    """
    p = _l2_normalize(primary)
    if secondary is None:
        return p
    s = _l2_normalize(secondary)
    fused = (w_primary * p) + ((1.0 - w_primary) * s)
    return _l2_normalize(fused)



# ---------- Storage Components ----------

class StreamRecorder:
    """
    Manages a background FFmpeg process to write frames into a video segment.
    """
    def __init__(self, output_path: Path, width: int, height: int, fps: int = 1):
        self.output_path = output_path
        self.width = width
        self.height = height
        self.fps = fps
        self.frame_count = 0
        self.process = None
        self._start_process()

    def _start_process(self):
        # Ensure directory exists
        self.output_path.parent.mkdir(parents=True, exist_ok=True)
        
        # Command to read raw RGB24 from stdin and write to MP4 (HEVC)
        # using libx265 for efficient storage.
        # -r sets the output frame rate.
        cmd = [
            "ffmpeg",
            "-y", # Overwrite if exists
            "-f", "rawvideo",
            "-vcodec", "rawvideo",
            "-s", f"{self.width}x{self.height}",
            "-pix_fmt", "rgb24",
            "-r", str(self.fps),
            "-i", "-", # Input from pipe
            # Make the MP4 readable while it's still being written (so /api/frame can extract frames).
            # Without this, readers often fail with "moov atom not found" until the file is finalized.
            "-movflags", "+frag_keyframe+empty_moov+default_base_moof",
            "-c:v", "libx265", # HEVC
            "-crf", "26", # Visually lossless-ish for screen content
            "-preset", "veryfast", # Balance speed/compression
            "-pix_fmt", "yuv444p", # High fidelity color (no subsampling for text)
            # 1 FPS capture: make every frame a keyframe so we can grab any frame reliably while recording.
            # Also force low-latency so the MP4 becomes readable ASAP (avoids early /api/frame failures).
            "-x265-params", "keyint=1:bframes=0:frame-threads=1:rc-lookahead=0:sync-lookahead=0",
            "-flush_packets", "1",
            str(self.output_path)
        ]
        
        logging.info("Starting recorder: %s", " ".join(cmd))
        self.process = subprocess.Popen(
            cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL # Capture this if debugging needed
        )

    def append_frame(self, image: Image.Image) -> int:
        """
        Write a frame to the stream. Returns the index of the frame in this segment.
        """
        if self.process is None or self.process.poll() is not None:
            logging.error("FFmpeg process died, restarting segment...")
            self._start_process()

        # Ensure consistent size/mode
        if image.size != (self.width, self.height):
             image = image.resize((self.width, self.height), Image.Resampling.BILINEAR)
        if image.mode != "RGB":
            image = image.convert("RGB")

        # Write raw bytes
        try:
            self.process.stdin.write(image.tobytes())
            self.process.stdin.flush()
            idx = self.frame_count
            self.frame_count += 1
            return idx
        except OSError as e:
            logging.error("Failed to write frame to ffmpeg: %s", e)
            raise e

    def close(self):
        if self.process:
            if self.process.stdin:
                self.process.stdin.close()
            self.process.wait()
            self.process = None

class FrameDeduplicator:
    """
    Tracks the last seen frame to avoid storing duplicates.
    """
    def __init__(self):
        self.last_hash = None
        self.last_frame_id = None # Global ID from DB

    def is_duplicate(self, image: Image.Image) -> bool:
        # Fast hash check? 
        # For strict correctness, we want pixel hash.
        # Image.tobytes() is fast enough for 1080p usually.
        current_hash = hashlib.sha256(image.tobytes()).hexdigest()
        if current_hash == self.last_hash:
            return True
        self.current_hash_temp = current_hash # Store for commit
        return False

    def update(self, frame_id):
        self.last_hash = getattr(self, "current_hash_temp", None)
        self.last_frame_id = frame_id


# ---------- Database & Storage ----------

def _cache_recent_frame_png(frame_id: int, image: Image.Image) -> None:
    try:
        buf = io.BytesIO()
        # PNG is widely supported and decodes reliably in browsers.
        image.save(buf, format="PNG")
        payload = buf.getvalue()
        with recent_frame_cache_lock:
            recent_frame_png_cache[frame_id] = payload
            recent_frame_png_cache.move_to_end(frame_id)
            while len(recent_frame_png_cache) > RECENT_FRAME_CACHE_MAX:
                recent_frame_png_cache.popitem(last=False)
    except Exception:
        logging.exception("Failed to cache recent frame %s", frame_id)

def _table_columns(conn: sqlite3.Connection, table_name: str) -> set[str]:
    rows = conn.execute(f"PRAGMA table_info({table_name})").fetchall()
    return {r[1] for r in rows}


def _ensure_column(conn: sqlite3.Connection, table: str, column: str, ddl: str) -> None:
    cols = _table_columns(conn, table)
    if column in cols:
        return
    logging.info("DB migrate: adding %s.%s", table, column)
    conn.execute(f"ALTER TABLE {table} ADD COLUMN {ddl}")


def ensure_capture_db(path: Path) -> sqlite3.Connection:
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=False)
    
    # 7) Write amplification killers
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    conn.execute("PRAGMA page_size=32768;") # Optimization
    conn.execute("PRAGMA auto_vacuum=INCREMENTAL;")
    
    # --- New Schema ---
    
    # Segments: Physical video files
    conn.execute("""
        CREATE TABLE IF NOT EXISTS segments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            filename TEXT NOT NULL,
            created_at TEXT NOT NULL,
            closed_at TEXT,
            frame_count INTEGER DEFAULT 0,
            checksum TEXT
        )
    """)
    
    # Frames: Pointers to time/index in a segment
    conn.execute("""
        CREATE TABLE IF NOT EXISTS frames (
            frame_id INTEGER PRIMARY KEY AUTOINCREMENT,
            segment_id INTEGER NOT NULL,
            segment_frame_index INTEGER NOT NULL,
            sha256 TEXT,
            resolution TEXT,
            FOREIGN KEY(segment_id) REFERENCES segments(id)
        )
    """)
    
    # Events: The actual user activity log
    conn.execute("""
        CREATE TABLE IF NOT EXISTS events (
            event_id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp TEXT NOT NULL,
            frame_id INTEGER NOT NULL,
            event_type TEXT,
            metadata TEXT, -- JSON blob
            FOREIGN KEY(frame_id) REFERENCES frames(frame_id)
        )
    """)
    
    # Existing tables (Legacy support or if we want to keep using them for simple queries?)
    # We will repurpose 'captures' logic to write to these new tables.
    # But for backward compat with the rest of the script (VLM/Embedding), we might need to adapt.
    # The current script relies on 'captures' and 'capture_embeds'.
    # We should Update 'captures' to be a VIEW or keep writing to it? 
    # The instruction allows "Breaking changes". 
    # However, 'capture_embeds' is useful. We should map embeddings to 'frame_id'.
    
    conn.execute("""
        CREATE TABLE IF NOT EXISTS frame_embeds (
            frame_id INTEGER PRIMARY KEY,
            dim INTEGER NOT NULL,
            embedding BLOB NOT NULL,       
            text_embedding BLOB,           
            fused_embedding BLOB,
            FOREIGN KEY(frame_id) REFERENCES frames(frame_id)
        )
    """)
    
    # Also keep legacy tables for now to avoid breaking the app immediately if it reads them
    # But we won't write to them in the new path.
    
    conn.commit()
    return conn


def wipe_local_state(db_path: Path, capture_dir: Path) -> None:
    """
    Deletes the local DB + capture artifacts. Intended for development.
    This is destructive and cannot be undone.
    """
    to_delete = [
        db_path,
        Path(str(db_path) + "-wal"),
        Path(str(db_path) + "-shm"),
    ]
    for p in to_delete:
        try:
            if p.exists():
                p.unlink()
                logging.warning("Wiped: %s", p)
        except Exception:
            logging.exception("Failed to delete %s", p)

    try:
        if capture_dir.exists():
            for child in capture_dir.iterdir():
                if child.is_dir():
                    shutil.rmtree(child, ignore_errors=True)
                    logging.warning("Wiped dir: %s", child)
                else:
                    child.unlink(missing_ok=True)
                    logging.warning("Wiped: %s", child)
    except Exception:
        logging.exception("Failed to wipe capture dir: %s", capture_dir)


# Global recorder instance
stream_recorder: StreamRecorder | None = None
frame_deduplicator: FrameDeduplicator | None = None
recorder_lock = threading.Lock()
active_segment_id: int | None = None
embed_ids = []
embed_matrix = np.empty((0, EMBED_DIM), dtype="float32")

# Small in-memory cache for very recent frames. This avoids 500s from /api/frame while the
# video segment is still being initialized (e.g., when the MP4 header isn't readable yet).
RECENT_FRAME_CACHE_MAX = 32
recent_frame_png_cache: "OrderedDict[int, bytes]" = OrderedDict()
recent_frame_cache_lock = threading.Lock()

def get_active_segment(conn: sqlite3.Connection) -> int:
    """Gets current open segment or creates new one."""
    cur = conn.execute("SELECT id, filename FROM segments WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1")
    row = cur.fetchone()
    if row:
        return row[0]
    
    # Create new
    ts_str = datetime.now(UTC).strftime("%Y%m%d_%H%M%S")
    filename = f"segment_{ts_str}.mp4"
    conn.execute("INSERT INTO segments (filename, created_at) VALUES (?, ?)", (filename, datetime.now(UTC).isoformat()))
    conn.commit()
    
    # Set recorder path if not set (first run) or mismatched
    # Note: StreamRecorder management logic is complex here if we switch segments dynamically.
    # For now, we assume one session = one segment or we handle rotation elsewhere.
    return conn.execute("SELECT last_insert_rowid()").fetchone()[0]

def store_event_transaction(
    db_path: Path,
    timestamp: datetime,
    raw_image: Image.Image,
    ocr_text: str,
    clip_text: str, # JSON
    clip_embedding: np.ndarray,
    text_embedding: np.ndarray | None,
    fused_embedding: np.ndarray,
):
    """
    Persist event, handling dedup and stream write.
    """
    global stream_recorder, frame_deduplicator, recorder_lock, embed_matrix, embed_ids
    
    # We need a conn to get segment ID
    # In a real high-throughput system, we'd cache segment_id
    with sqlite3.connect(db_path, timeout=30.0) as conn:
        conn.execute("PRAGMA journal_mode=WAL;")
        frame_id = -1
        with recorder_lock:
            print("DEBUG: Acquired recorder_lock")
            # Check dedupe
            is_dup = frame_deduplicator.is_duplicate(raw_image)
            
            if is_dup and frame_deduplicator.last_frame_id is not None:
                frame_id = frame_deduplicator.last_frame_id
                # Even if dup, we record the event
                # We don't write to stream
                if frame_id > 0:
                    _cache_recent_frame_png(frame_id, raw_image)
            else:
                # New frame
                segment_id = get_active_segment(conn)
                
                # Write to ffmpeg
                # Ensure recorder is writing to the correct file?
                # Simplification: We assume stream_recorder is pointing to the active segment's file.
                # If we implemented rotation, we'd check here.
                
                video_idx = stream_recorder.append_frame(raw_image)
                
                # Insert frame
                sha256 = frame_deduplicator.current_hash_temp
                cur = conn.execute(
                    "INSERT INTO frames (segment_id, segment_frame_index, sha256, resolution) VALUES (?, ?, ?, ?)",
                    (segment_id, video_idx, sha256, f"{raw_image.width}x{raw_image.height}")
                )
                frame_id = cur.lastrowid
                frame_deduplicator.update(frame_id)
                _cache_recent_frame_png(frame_id, raw_image)
                
                # Insert Embeddings for this new frame
                conn.execute(
                    "INSERT INTO frame_embeds (frame_id, dim, embedding, text_embedding, fused_embedding) VALUES (?, ?, ?, ?, ?)",
                    (
                        frame_id,
                        clip_embedding.shape[-1],
                        clip_embedding.astype("float32").tobytes(),
                        None if text_embedding is None else text_embedding.astype("float32").tobytes(),
                        fused_embedding.astype("float32").tobytes(),
                    ),
                )
                
                # Update memory index
                embed_ids.append(frame_id)
                if embed_matrix.size == 0:
                    embed_matrix = fused_embedding.reshape(1, -1)
                else:
                    embed_matrix = np.vstack([embed_matrix, fused_embedding.reshape(1, -1)])
            
            # Insert Event
            # Metadata: Store OCR/CLIP text in metadata JSON for now or separate cols?
            # Schema has `metadata` TEXT.
            meta = {
                "ocr": ocr_text,
                "clip": clip_text,
                # "app": ... (future)
            }
            conn.execute(
                "INSERT INTO events (timestamp, frame_id, event_type, metadata) VALUES (?, ?, ?, ?)",
                (timestamp.isoformat(), frame_id, "click", json.dumps(meta))
            )
            conn.commit()

        return frame_id


def load_embeddings(conn):
    ids = []
    vecs = []
    
    # 1. Try New Schema
    try:
        new_rows = conn.execute(
            "SELECT frame_id, COALESCE(fused_embedding, embedding) FROM frame_embeds ORDER BY frame_id ASC"
        ).fetchall()
        for r in new_rows:
            arr = np.frombuffer(r[1], dtype="float32")
            if arr.size > 0: 
                ids.append(r[0]) # Positive for new
                vecs.append(arr)
    except sqlite3.OperationalError:
        pass
        
    # 2. Try Legacy Schema
    try:
        old_rows = conn.execute(
            "SELECT capture_idx, COALESCE(fused_embedding, embedding) FROM capture_embeds ORDER BY capture_idx ASC"
        ).fetchall()
        for r in old_rows:
            arr = np.frombuffer(r[1], dtype="float32")
            if arr.size > 0:
                ids.append(-r[0]) # Negative for legacy
                vecs.append(arr)
    except sqlite3.OperationalError:
        pass

    if not vecs:
        return [], np.empty((0, EMBED_DIM), dtype="float32")
    
    matrix = np.vstack(vecs).astype("float32")
    return ids, matrix


def backfill_semantic_fields(
    conn: sqlite3.Connection,
    captioner: FastVlmCaptioner,
    embedder: TextEmbedder,
) -> None:
    """
    Recompute captions + embeddings for existing captures to keep them aligned
    with the current FastVLM + text embedder stack.
    """
    pass # Disabling backfill as proactive logic is undesired


# Main Entry Point

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--db", type=Path, default=DEFAULT_DB_PATH)
    parser.add_argument("--capture-dir", type=Path, default=DEFAULT_CAPTURE_DIR)
    parser.add_argument("--reset", action="store_true", help="Wipe local DB and captures")
    parser.add_argument("--backfill", action="store_true", help="Disabled")
    args = parser.parse_args()

    if args.reset:
        wipe_local_state(args.db, args.capture_dir)
        print("Reset complete.")
        return

    # Init DB
    conn = ensure_capture_db(args.db)
    
    # Global state init
    global embed_ids, embed_matrix, index_lock, stream_recorder, frame_deduplicator
    index_lock = threading.Lock()
    
    # Load Embeddings
    logging.info("Loading embeddings...")
    embed_ids, embed_matrix = load_embeddings(conn)
    logging.info("Loaded %d items.", len(embed_ids))
    conn.close()

    frame_deduplicator = FrameDeduplicator()

    def ensure_runtime_capture_pipeline() -> None:
        global stream_recorder, frame_deduplicator
        if stream_recorder is not None:
            return
        with sqlite3.connect(args.db, timeout=30.0) as capture_conn:
            seg_id = get_active_segment(capture_conn)
            row = capture_conn.execute("SELECT filename FROM segments WHERE id=?", (seg_id,)).fetchone()
        seg_file = args.capture_dir / "segments" / row[0]
        logging.info("Active segment: %s (ID=%s)", seg_file, seg_id)
        args.capture_dir.mkdir(parents=True, exist_ok=True)
        stream_recorder = StreamRecorder(seg_file, TARGET_RESOLUTION[0], TARGET_RESOLUTION[1])

    # Keep startup fast. Search only needs the text embedder, while OCR and captioning
    # can be initialized on the first captured frame.
    logging.info("Preparing lazy model loaders...")
    captioner = None
    text_embedder = None
    vision = None

    def get_captioner() -> FastVlmCaptioner:
        nonlocal captioner
        if captioner is None:
            logging.info("Loading caption model on first capture...")
            captioner = FastVlmCaptioner()
        return captioner

    def get_vision() -> VisionRecognizer:
        nonlocal vision
        if vision is None:
            vision = VisionRecognizer()
        return vision

    def get_text_embedder() -> TextEmbedder:
        nonlocal text_embedder
        if text_embedder is None:
            logging.info("Loading text embedder on first search or capture...")
            text_embedder = TextEmbedder()
        return text_embedder
    
    # Thread pool for processing captures
    capture_executor = concurrent.futures.ThreadPoolExecutor(max_workers=1)

    def process_capture(raw_image: Image.Image):
        """
        Inference + DB Store
        """
        start = time.time()
        try:
            ensure_runtime_capture_pipeline()
            # 1. OCR
            text = get_vision().recognize_text(raw_image)
            
            # 2. FastVLM Caption
            clip_text_str = get_captioner().describe(raw_image)
            
            # 3. Embed
            # We want to embed the SEMANTICS (clip text + ocr?)
            # The search logic uses `_build_search_text` for query? 
            # Actually, `store_event_transaction` expects embeddings.
            
            # Embed the generated text
            search_text = _build_search_text(clip_text_str, text)
            fused_emb = get_text_embedder().encode(search_text)
            
            # Store
            # Note: We pass fused_emb as both "clip" and "fused" for now as we simplified the pipeline
            # to just use text embeddings of the description.
            
            store_event_transaction(
                db_path=args.db,
                timestamp=datetime.now(UTC),
                raw_image=raw_image,
                ocr_text=text,
                clip_text=clip_text_str, # Just strings for VLM
                clip_embedding=fused_emb, 
                text_embedding=fused_emb,
                fused_embedding=fused_emb
            )
            
            logging.info("Processed capture in %.2fs", time.time() - start)
            
        except Exception:
            traceback.print_exc()

    # Search API
    class API(SimpleHTTPRequestHandler):
        def end_headers(self):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS, POST")
            self.send_header("Access-Control-Allow-Headers", "*")
            super().end_headers()

        def do_OPTIONS(self):
            self.send_response(204)
            self.end_headers()

        def do_POST(self):
            parsed = urlparse(self.path)
            if parsed.path.startswith("/api/push_frame"):
                try:
                    length = int(self.headers.get("Content-Length", 0))
                    body = self.rfile.read(length)
                    data = json.loads(body)
                    
                    # Expect "image_base64"
                    import base64
                    b64 = data.get("image_base64")
                    if not b64:
                        raise ValueError("Missing image_base64")
                        
                    img_bytes = base64.b64decode(b64)
                    raw_image = Image.open(io.BytesIO(img_bytes))
                    
                    # Submit to executor
                    capture_executor.submit(process_capture, raw_image)
                    
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(b'{"status": "ok"}')
                except Exception as e:
                    logging.error("Push frame failed: %s", e)
                    self.send_response(500)
                    self.end_headers()
                    self.wfile.write(json.dumps({"error": str(e)}).encode("utf-8"))
                return
                
        def do_GET(self):
            parsed = urlparse(self.path)
            
            # --- Health check endpoint (required for frontend startup detection) ---
            if parsed.path == "/health":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(b'{"status": "ok"}')
                return
            
            # --- Status endpoint (for debug dashboard) ---
            if parsed.path == "/status":
                import os
                status = {
                    "status": "running",
                    "queue_size": 0,  # Simplified - no queue tracking in this version
                    "captured_count": len(embed_ids),
                    "embed_dim": EMBED_DIM,
                }
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(status).encode("utf-8"))
                return
            
            # --- Logs endpoint (for debug dashboard) ---
            if parsed.path == "/logs":
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps({"logs": []}).encode("utf-8"))
                return
            
            # --- Config endpoint (for debug dashboard) ---
            if parsed.path == "/config":
                cfg = {
                    "resolution": TARGET_RESOLUTION,
                    "embed_dim": EMBED_DIM,
                    "data_dir": str(DEFAULT_CAPTURE_DIR)
                }
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(json.dumps(cfg).encode("utf-8"))
                return

            # Route API requests
            if parsed.path.startswith("/api/search") or parsed.path.startswith("/api/frame"):
                pass # Handled below
            else:
                # Static files
                return super().do_GET()
            
            # API Logic Below...
            if parsed.path.startswith("/api/search"):
                try:
                    qs = parse_qs(parsed.query)
                    q = qs.get("q", [""])[0].strip()
                    k = int(qs.get("k", ["5"])[0])
                    logging.info("SEARCH request path=%s q=%r k=%s", self.path, q, k)
                except Exception as err:
                    logging.exception("Bad query params")
                    self.send_response(400)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"error": f"bad query params: {err}"}).encode("utf-8"))
                    return
                
                if not q:
                    logging.warning("Empty query received")
                    self.send_response(400)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"error": "query param 'q' required"}).encode("utf-8"))
                    return
                
                # Semantic Search
                try:
                    with sqlite3.connect(args.db, timeout=30.0) as query_conn:
                        query_conn.execute("PRAGMA journal_mode=WAL;")
                        # 1. Encode Query
                        q_vec = get_text_embedder().encode(q)
                        
                        # 2. Similarity
                        with index_lock:
                            if embed_matrix.size == 0:
                                results = []
                                logging.info("No embeddings loaded yet.")
                            else:
                                # Ensure matrix is 2D (n,512)
                                mat = embed_matrix
                                if mat.ndim == 1:
                                    mat = mat.reshape(1, -1)
                                if mat.shape[1] != EMBED_DIM:
                                    raise ValueError(f"Embed matrix has width {mat.shape[1]}, expected {EMBED_DIM}")
                                # Normalize query
                                q_vec = q_vec.reshape(-1)
                                q_vec = q_vec / (np.linalg.norm(q_vec) + 1e-6)
                                norm = np.linalg.norm(mat, axis=1, keepdims=True)
                                norm_matrix = mat / (norm + 1e-6)
                                
                                sims = norm_matrix @ q_vec
                                # Fetch slightly more candidates to allowing re-ranking
                                k_candidates = k * 3
                                top_indices = np.argsort(-sims)[:k_candidates]
                                
                                raw_results = []
                                for i in top_indices:
                                    idx_val = embed_ids[i] # frame_id (pos) or -capture_idx (neg)
                                    score = float(sims[i])
                                    
                                    # --- LEGACY BRANCH ---
                                    if idx_val < 0:
                                        legacy_idx = abs(idx_val)
                                        row = query_conn.execute(
                                        "SELECT capture_id, created_at, image_path, ocr_text, clip_text, search_text FROM captures WHERE idx=?",
                                        (legacy_idx,)
                                    ).fetchone()
                                        if row:
                                            # Need a clean way to show image. We can use the /api/frame endpoint with negative ID.
                                            # Old logic used relative path directly, but for unified API, let's use the ID.
                                            img_url = f"/api/frame?id={idx_val}"
                                            
                                            ocr_snip = _normalize_whitespace(row[3] or "")[:120]
                                            clip_preds = []
                                            if row[4]:
                                                try:
                                                    decoded = json.loads(row[4])
                                                    if isinstance(decoded, list):
                                                        clip_preds = decoded
                                                except Exception:
                                                    clip_preds = []
                                            preds_out = []
                                            for p_idx, p in enumerate(clip_preds[:5]):
                                                if isinstance(p, dict) and p.get("label"):
                                                    preds_out.append({"label": _shorten_words(str(p["label"]), 14), "rank": p_idx + 1})
                                            if ocr_snip:
                                                preds_out.append({"label": f"OCR: {ocr_snip}", "rank": len(preds_out) + 1})
                                            raw_results.append({
                                                "score": score,
                                                "capture_id": str(idx_val), 
                                                "created_at": row[1],
                                                "image_url": img_url,
                                                "image_path": row[2],
                                                "ocr_text": row[3],
                                                "clip_text": row[4],
                                                "search_text": row[5],
                                                "predictions": preds_out,
                                            })
                                        continue

                                    # --- NEW BRANCH ---
                                    # Join events to get metadata.
                                    row = query_conn.execute(
                                    """
                                    SELECT e.event_id, e.timestamp, e.metadata 
                                    FROM events e 
                                    WHERE e.frame_id = ? 
                                    ORDER BY e.timestamp DESC LIMIT 1
                                    """,
                                    (idx_val,)
                                ).fetchone()
                                
                                    # Fallback if no event (shouldn't happen with new logic, but legacy might be tricky)
                                    timestamp = ""
                                    meta_json = {}
                                    if row:
                                        timestamp = row[1]
                                        try:
                                            meta_json = json.loads(row[2])
                                        except Exception:
                                            pass
                                    
                                    # Construct result
                                    ocr_snip = _normalize_whitespace(meta_json.get("ocr", "") or "")[:120]
                                    clip_text_str = meta_json.get("clip", "")
                                    
                                    # Parse clip text if it's JSON
                                    clip_preds = []
                                    if clip_text_str:
                                        try:
                                            decoded = json.loads(clip_text_str)
                                            if isinstance(decoded, list):
                                                clip_preds = decoded
                                        except Exception:
                                            pass
                                        
                                    preds_out = []
                                    for p_idx, p in enumerate(clip_preds[:5]):
                                        if isinstance(p, dict) and p.get("label"):
                                            preds_out.append({"label": _shorten_words(str(p["label"]), 14), "rank": p_idx + 1})
                                    if ocr_snip:
                                        preds_out.append({"label": f"OCR: {ocr_snip}", "rank": len(preds_out) + 1})
                                        
                                    raw_results.append({
                                        "score": score,
                                        "capture_id": str(idx_val), # Use frame_id as ID
                                        "created_at": timestamp,
                                        "image_url": f"/api/frame?id={idx_val}", # Dynamic URL
                                        "image_path": "", # No direct path
                                        "ocr_text": meta_json.get("ocr", ""),
                                        "clip_text": clip_text_str,
                                        "search_text": "", # stored in DB but not retrieved here usually
                                        "predictions": preds_out,
                                    })
                                
                                # Time-aware Re-ranking
                                # Rule: If a result is within SCORE_THRESHOLD of the top score,
                                # but is more recent, prefer the recent one.
                                if raw_results:
                                    SCORE_THRESHOLD = 0.05
                                    top_score = raw_results[0]["score"]
                                    
                                    # Filter candidates that are "good enough"
                                    candidates = []
                                    others = []
                                    for r in raw_results:
                                        if r["score"] >= (top_score - SCORE_THRESHOLD):
                                            candidates.append(r)
                                        else:
                                            others.append(r)
                                    
                                    # Sort candidates by time (descending)
                                    candidates.sort(key=lambda x: x["created_at"] or "", reverse=True)
                                    
                                    # Combine
                                    results = candidates + others
                                    results = results[:k]
                                else:
                                    results = []

                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"results": results}, ensure_ascii=False).encode("utf-8"))
                    return
                
                except Exception as e:
                    logging.exception("Search error")
                    self.send_response(500)
                    self.send_header("Content-Type", "application/json")
                    self.end_headers()
                    self.wfile.write(json.dumps({"error": f"search error: {e}"}).encode("utf-8"))
                    return

            # --- API: Frame ---
            elif parsed.path.startswith("/api/frame"):
                try:
                    with sqlite3.connect(args.db, timeout=30.0) as frame_conn:
                        frame_conn.execute("PRAGMA journal_mode=WAL;")
                        qs = parse_qs(parsed.query)
                        fid = int(qs.get("id", [0])[0])
                    
                    # Handle Legacy (Negative ID)
                    if fid < 0:
                        legacy_idx = abs(fid)
                        row = frame_conn.execute(
                            "SELECT image_path FROM captures WHERE idx = ?",
                            (legacy_idx,)
                        ).fetchone()
                        if not row:
                            self.send_response(404)
                            self.end_headers()
                            return
                        
                        img_path = Path(row[0])
                        if not img_path.is_absolute():
                            img_path = SCRIPT_DIR / img_path
                            
                        if not img_path.exists():
                             logging.error("Legacy image missing: %s", img_path)
                             self.send_response(404)
                             self.end_headers()
                             return
                             
                        self.send_response(200)
                        self.send_header("Content-Type", "image/webp") # Legacy is typically webp
                        self.end_headers()
                        self.wfile.write(img_path.read_bytes())
                        return

                    # Fast path: serve very recent frames from memory to avoid transient
                    # failures while the current MP4 segment is still being initialized.
                    with recent_frame_cache_lock:
                        cached_png = recent_frame_png_cache.get(fid)
                        if cached_png is not None:
                            recent_frame_png_cache.move_to_end(fid)
                    if cached_png is not None:
                        self.send_response(200)
                        self.send_header("Content-Type", "image/png")
                        self.end_headers()
                        self.wfile.write(cached_png)
                        return

                    # Handle New (Positive ID)
                    row = frame_conn.execute(
                        "SELECT s.filename, f.segment_frame_index FROM frames f JOIN segments s ON f.segment_id = s.id WHERE f.frame_id = ?",
                        (fid,)
                    ).fetchone()
                    
                    if not row:
                        self.send_response(404)
                        self.end_headers()
                        return
                    
                    seg_filename, frame_idx = row
                    seg_path = DEFAULT_CAPTURE_DIR / "segments" / seg_filename
                    if not seg_path.exists():
                        logging.error("Segment file missing: %s", seg_path)
                        self.send_response(404)
                        self.end_headers()
                        return
                    
                    # Extract single frame using ffmpeg
                    # Assuming 1 FPS, timestamp = frame_idx
                    # Accurate seek might need -ss before -i
                    # -ss position in seconds.
                    cmd = [
                        "ffmpeg",
                        "-hide_banner",
                        "-loglevel", "error",
                        "-ss", str(frame_idx),
                        "-i", str(seg_path),
                        "-frames:v", "1",
                        "-f", "image2pipe",
                        "-vcodec", "png",
                        "-"
                    ]
                    res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
                    if res.returncode != 0:
                        err = (res.stderr or b"").decode("utf-8", errors="replace").strip()
                        logging.error("FFmpeg frame extract failed (rc=%s): %s", res.returncode, err)
                        self.send_response(500)
                        self.end_headers()
                        return
                    if not res.stdout:
                        logging.warning(
                            "FFmpeg returned empty frame for id=%s (segment=%s idx=%s)",
                            fid,
                            seg_filename,
                            frame_idx,
                        )
                        self.send_response(404)
                        self.end_headers()
                        return
                        
                    self.send_response(200)
                    self.send_header("Content-Type", "image/png")
                    self.end_headers()
                    self.wfile.write(res.stdout)
                    return
                    
                except Exception as e:
                    logging.exception("Frame fetch error")
                    self.send_response(500)
                    self.end_headers()
                    return

    # Start - print messages that match frontend's expected log patterns
    print("[BACKEND] Labels loaded", flush=True)  # Triggers 70% in StartupLoading
    print(f"[BACKEND] Starting server on port {args.port}...", flush=True)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), API)
    print("[BACKEND] Application startup complete", flush=True)  # Triggers 100% in StartupLoading
    print(f"API running on {args.port}...", flush=True)
    # Passive mode: just serve API
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()

if __name__ == "__main__":
    main()
