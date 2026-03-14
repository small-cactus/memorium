#!/usr/bin/env python3
from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path


def _table_columns(conn: sqlite3.Connection, table: str) -> set[str]:
    return {row[1] for row in conn.execute(f"PRAGMA table_info({table})").fetchall()}


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(description="Sanity-check Space Clip SQLite schema/embeddings.")
    parser.add_argument("--db", type=Path, default=repo_root / "mobileclip.sqlite")
    args = parser.parse_args()

    if not args.db.exists():
        print(f"[error] db not found: {args.db}", file=sys.stderr)
        return 2

    conn = sqlite3.connect(args.db)
    try:
        cap_cols = _table_columns(conn, "captures")
        emb_cols = _table_columns(conn, "capture_embeds")
    except sqlite3.OperationalError as e:
        print(f"[error] missing tables: {e}", file=sys.stderr)
        return 3

    missing_caps = sorted({"clip_text", "search_text"} - cap_cols)
    missing_embs = sorted({"text_embedding", "fused_embedding"} - emb_cols)

    if missing_caps:
        print(f"[error] captures missing columns: {', '.join(missing_caps)}", file=sys.stderr)
    if missing_embs:
        print(f"[error] capture_embeds missing columns: {', '.join(missing_embs)}", file=sys.stderr)

    total = conn.execute("SELECT COUNT(*) FROM capture_embeds").fetchone()[0]
    fused = 0
    if "fused_embedding" in emb_cols:
        fused = conn.execute("SELECT COUNT(*) FROM capture_embeds WHERE fused_embedding IS NOT NULL").fetchone()[0]

    print(f"[ok] rows: total_embeds={total} fused_embeds={fused}")
    if total and not fused:
        print("[warn] DB has embeddings but no fused embeddings yet; run `space_clip.py --backfill-only`.", file=sys.stderr)

    return 0 if not (missing_caps or missing_embs) else 1


if __name__ == "__main__":
    raise SystemExit(main())

