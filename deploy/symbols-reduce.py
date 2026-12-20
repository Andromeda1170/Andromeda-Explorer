#!/usr/bin/env python3
"""Reduce symbols/noto/ to the Noto Emoji files that the project uses.

The script searches app/src, www and services for emoji characters and keeps
the matching files in symbols/noto/ (emoji_u<codepoint>.svg). All other SVG
files are moved, not deleted, to a folder outside the project
(default: ../noto-unused next to the project folder).

Usage (in the project folder):
    python3 deploy/symbols-reduce.py            # show what would be moved
    python3 deploy/symbols-reduce.py --move     # move unused files
    python3 deploy/symbols-reduce.py --move --unused /path/to/folder
"""
import argparse
import pathlib
import re
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
SCAN = ["app/src", "www", "services"]
SKIP_DIRS = {"node_modules", "vendor", "dist", "fonts", "downloads"}
EXTS = {".js", ".html", ".py", ".css", ".json", ".java"}

# Emoji code points (no variation selectors, no ZWJ). Arrows (U+2190–21FF)
# and geometric shapes (U+25A0–25FF) are left out on purpose: they are used
# as plain text symbols (turn arrows, triangles) and stay in the text font.
EMOJI_RE = re.compile(
    "[\U0001F000-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF\u2300-\u23FF]"
)


def used_codepoints():
    cps = set()
    for base in SCAN:
        for p in (ROOT / base).rglob("*"):
            if not p.is_file() or p.suffix not in EXTS:
                continue
            if any(part in SKIP_DIRS for part in p.parts):
                continue
            try:
                text = p.read_text(encoding="utf-8")
            except (UnicodeDecodeError, OSError):
                continue
            cps.update(ord(c) for c in EMOJI_RE.findall(text))
    return cps


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--move", action="store_true", help="move unused files")
    ap.add_argument("--unused", default=str(ROOT.parent / "noto-unused"),
                    help="target folder for unused files (outside the project)")
    args = ap.parse_args()

    noto = ROOT / "symbols" / "noto"
    files = {p.name: p for p in noto.glob("emoji_u*.svg")}
    cps = used_codepoints()
    keep = {f"emoji_u{cp:x}.svg" for cp in cps}
    present = keep & files.keys()
    # Characters without a Noto file (arrows, check marks) stay text
    text_only = sorted(cp for cp in cps if f"emoji_u{cp:x}.svg" not in files)
    unused = sorted(files.keys() - keep)

    print(f"used emoji: {len(cps)}, with Noto file: {len(present)}, "
          f"text only: {len(text_only)}, unused files: {len(unused)}")
    if text_only:
        print("text only:", " ".join(chr(cp) for cp in text_only))
    if not args.move:
        print("dry run, nothing moved (use --move)")
        return 0

    target = pathlib.Path(args.unused).resolve()
    if ROOT in target.parents or target == ROOT:
        print("target folder must be outside the project", file=sys.stderr)
        return 1
    target.mkdir(parents=True, exist_ok=True)
    for name in unused:
        shutil.move(str(files[name]), str(target / name))
    print(f"moved {len(unused)} files to {target}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
