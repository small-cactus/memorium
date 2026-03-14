
from huggingface_hub import snapshot_download
import os

# Download only S0 models and JSONs (for potential tokenizer config)
allow_patterns = [
    "mobileclip_s0_*.mlpackage/**/*",
    "*.json",
    "*.txt"
]

path = snapshot_download(
    repo_id="apple/coreml-mobileclip",
    local_dir="models/mobileclip-s0",
    allow_patterns=allow_patterns,
    local_dir_use_symlinks=False
)
print(f"Downloaded to {path}")
