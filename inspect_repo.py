
from huggingface_hub import list_repo_files

files = list_repo_files("apple/coreml-mobileclip")
for f in files:
    print(f)
