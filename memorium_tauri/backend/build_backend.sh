#!/bin/bash
set -e

# Build the python backend into a standalone executable
# We use --onedir for now to avoid unpacking overhead, but --onefile is cleaner.
# Let's stick to --onefile as requested for "self contained package" but handle the caveats.
# Actually, for Tauri sidecars, a single binary is standard.

echo "Building space_clip..."

# Clean previous builds
rm -rf build dist

# Bundle
# Get module paths dynamically
MLX_PATH=$(python3 -c "import mlx; print(mlx.__path__[0])")
MLX_VLM_PATH=$(python3 -c "import mlx_vlm; print(mlx_vlm.__path__[0])")

# Use python3 explicit module run to ensure 3.13 env
python3 -m PyInstaller --noconfirm --clean --name space_clip \
    --onefile \
    --add-data "labels.txt:." \
    --add-data "$MLX_PATH:mlx" \
    --add-data "$MLX_VLM_PATH:mlx_vlm" \
    --collect-all "mlx" \
    --collect-all "mlx_vlm" \
    --collect-all "librosa" \
    --collect-all "datasets" \
    --collect-all "transformers" \
    --collect-all "tokenizers" \
    --collect-all "sentence_transformers" \
    --collect-all "Foundation" \
    --collect-all "Vision" \
    --collect-all "Quartz" \
    --collect-all "AppKit" \
    --collect-all "objc" \
    --hidden-import "Foundation" \
    --hidden-import "Vision" \
    --hidden-import "Quartz" \
    --hidden-import "AppKit" \
    --hidden-import "Cocoa" \
    --hidden-import "objc" \
    --hidden-import "CoreFoundation" \
    --copy-metadata "numpy" \
    --copy-metadata "accelerate" \
    --copy-metadata "transformers" \
    --copy-metadata "tokenizers" \
    --copy-metadata "huggingface_hub" \
    --copy-metadata "safetensors" \
    --copy-metadata "sentence_transformers" \
    --copy-metadata "timm" \
    --exclude-module sentry_sdk \
    --exclude-module PyQt5 \
    --exclude-module PyQt6 \
    --exclude-module PySide2 \
    --exclude-module PySide6 \
    --exclude-module tkinter \
    --exclude-module matplotlib \
    --exclude-module IPython \
    --hidden-import="sklearn.utils._cython_blas" \
    --hidden-import="sklearn.neighbors.typedefs" \
    --hidden-import="sklearn.neighbors.quad_tree" \
    --hidden-import="sklearn.tree._utils" \
    --hidden-import="sentence_transformers" \
    --hidden-import="Vision" \
    --hidden-import="Quartz" \
    --hidden-import="CoreFoundation" \
    --collect-all "sentence_transformers" \
    space_clip.py

echo "Build complete. Binary is in dist/space_clip"
