import argparse
from pathlib import Path
import time
import urllib.error
import urllib.request

MODELS_DIR = Path(__file__).resolve().parent / "models"
PIPER_DIR = MODELS_DIR / "piper"

KOKORO_ASSETS = {
    "kokoro-v1.0.onnx": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/kokoro-v1.0.onnx",
    "voices-v1.0.bin": "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/voices-v1.0.bin",
}

PIPER_HINDI_BASE = "https://huggingface.co/rhasspy/piper-voices/resolve/main/hi/hi_IN"

PIPER_ASSETS = {
    "hi_IN-rohan-medium.onnx": f"{PIPER_HINDI_BASE}/rohan/medium/hi_IN-rohan-medium.onnx",
    "hi_IN-rohan-medium.onnx.json": f"{PIPER_HINDI_BASE}/rohan/medium/hi_IN-rohan-medium.onnx.json",
    "hi_IN-priyamvada-medium.onnx": f"{PIPER_HINDI_BASE}/priyamvada/medium/hi_IN-priyamvada-medium.onnx",
    "hi_IN-priyamvada-medium.onnx.json": f"{PIPER_HINDI_BASE}/priyamvada/medium/hi_IN-priyamvada-medium.onnx.json",
    "hi_IN-pratham-medium.onnx": f"{PIPER_HINDI_BASE}/pratham/medium/hi_IN-pratham-medium.onnx",
    "hi_IN-pratham-medium.onnx.json": f"{PIPER_HINDI_BASE}/pratham/medium/hi_IN-pratham-medium.onnx.json",
}


def download_file(url: str, destination: Path, force: bool = False, max_attempts: int = 4) -> None:
    if destination.exists() and destination.stat().st_size > 0 and not force:
        size_mb = destination.stat().st_size / (1024 * 1024)
        print(f"Skipping {destination.name} (already exists, {size_mb:.2f} MB)")
        return

    tmp_path = destination.with_suffix(destination.suffix + ".tmp")

    for attempt in range(1, max_attempts + 1):
        try:
            existing_bytes = tmp_path.stat().st_size if tmp_path.exists() else 0
            headers = {"User-Agent": "VoiceStudio/2.0"}
            if existing_bytes > 0:
                headers["Range"] = f"bytes={existing_bytes}-"

            print(f"Downloading {destination.name} (attempt {attempt}/{max_attempts}) ...")
            request = urllib.request.Request(url, headers=headers)

            with urllib.request.urlopen(request, timeout=180) as response:
                status = getattr(response, "status", 200)
                append_mode = existing_bytes > 0 and status == 206
                mode = "ab" if append_mode else "wb"
                downloaded = existing_bytes if append_mode else 0
                content_len = int(response.headers.get("Content-Length") or 0)
                total = downloaded + content_len if content_len > 0 else 0
                last_pct = -1

                with tmp_path.open(mode) as out_file:
                    while True:
                        chunk = response.read(1024 * 256)
                        if not chunk:
                            break
                        out_file.write(chunk)
                        downloaded += len(chunk)
                        if total > 0:
                            pct = int(downloaded * 100 / total)
                            if pct >= last_pct + 10 or pct == 100:
                                last_pct = pct
                                print(
                                    f"  {destination.name}: {pct}% "
                                    f"({downloaded / (1024 * 1024):.1f} / {total / (1024 * 1024):.1f} MB)"
                                )

            tmp_path.replace(destination)
            print(f"Saved {destination}")
            return
        except (urllib.error.URLError, OSError, TimeoutError) as exc:
            if attempt >= max_attempts:
                raise
            wait_seconds = attempt * 2
            print(f"  Retry {destination.name} in {wait_seconds}s after error: {exc}")
            time.sleep(wait_seconds)


def main() -> None:
    parser = argparse.ArgumentParser(description="Download Kokoro and Piper Hindi ONNX models for Voice Studio.")
    parser.add_argument("--force", action="store_true", help="Re-download files even if they already exist.")
    parser.add_argument("--kokoro-only", action="store_true", help="Download only Kokoro ONNX model files.")
    parser.add_argument("--piper-only", action="store_true", help="Download only Piper Hindi ONNX model files.")
    args = parser.parse_args()

    MODELS_DIR.mkdir(parents=True, exist_ok=True)
    PIPER_DIR.mkdir(parents=True, exist_ok=True)

    if not args.piper_only:
        for filename, url in KOKORO_ASSETS.items():
            download_file(url, MODELS_DIR / filename, force=args.force)

    if not args.kokoro_only:
        for filename, url in PIPER_ASSETS.items():
            download_file(url, PIPER_DIR / filename, force=args.force)

    print(f"Kokoro models directory: {MODELS_DIR}")
    print(f"Piper Hindi models directory: {PIPER_DIR}")


if __name__ == "__main__":
    main()
