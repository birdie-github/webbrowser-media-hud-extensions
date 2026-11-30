#!/usr/bin/env python3
"""Package Firefox (.xpi) and Chrome (.zip) HUD extensions from a clean source checkout."""

import argparse
import json
import shutil
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
TARGETS = {"image": "image_format_resolution_hud", "video-audio": "video_audio_codec_hud"}
BROWSERS = ("firefox", "chrome")


def collect_entries(target, browser):
    source = ROOT / target
    manifest_path = source / f"manifest.{browser}.json"
    version = json.loads(manifest_path.read_text(encoding="utf-8"))["version"]

    entries = [(manifest_path, Path("manifest.json"))]
    adapters_root = source / "adapters"
    for path in sorted(source.rglob("*")):
        if not path.is_file():
            continue
        if path == source / "icons/source.jpg" or path.name.startswith("manifest."):
            continue
        if adapters_root in path.parents:
            continue
        entries.append((path, path.relative_to(source)))

    target_adapter = adapters_root / browser
    if target_adapter.is_dir():
        for path in sorted(target_adapter.rglob("*")):
            if path.is_file():
                entries.append((path, path.relative_to(target_adapter)))

    shared_root = ROOT / "shared"
    shared_adapters = shared_root / "adapters"
    for path in sorted(shared_root.iterdir()):
        if path.is_file():
            entries.append((path, path.relative_to(ROOT)))
    shared_adapter = shared_adapters / browser
    if shared_adapter.is_dir():
        for path in sorted(shared_adapter.iterdir()):
            if path.is_file():
                entries.append((path, Path("shared") / path.name))

    entries.append((ROOT / "LICENSE", Path("LICENSE")))
    return version, entries


def package(target, browser, unpacked=False):
    version, entries = collect_entries(target, browser)
    suffix = ".xpi" if browser == "firefox" else "-chrome.zip"
    destination = ROOT / "dist" / f"{TARGETS[target]}-{version}{suffix}"
    destination.parent.mkdir(exist_ok=True)

    with NamedTemporaryFile(dir=destination.parent, delete=False) as temporary:
        staging = Path(temporary.name)
    try:
        with ZipFile(staging, "w", ZIP_DEFLATED, strict_timestamps=False) as archive:
            for src, rel in entries:
                archive.write(src, rel)
        staging.replace(destination)
    finally:
        staging.unlink(missing_ok=True)
    print(destination)

    if unpacked:
        unpacked_dir = ROOT / "dist" / "unpacked" / browser / target
        if unpacked_dir.exists():
            shutil.rmtree(unpacked_dir)
        for src, rel in entries:
            dest = unpacked_dir / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dest)
        print(unpacked_dir)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", nargs="?", choices=TARGETS)
    parser.add_argument("--browser", choices=(*BROWSERS, "all"), default="all")
    parser.add_argument("--unpacked", action="store_true", help="Also write unpacked directories under dist/unpacked/")
    args = parser.parse_args()
    targets = [args.target] if args.target else list(TARGETS)
    browsers = list(BROWSERS) if args.browser == "all" else [args.browser]
    for browser in browsers:
        for name in targets:
            package(name, browser, unpacked=args.unpacked)
