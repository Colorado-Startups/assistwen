#!/usr/bin/env python3
"""Fail on Unicode em dashes or spaced en dashes in tracked text files."""
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
SKIP_DIRS = {".git", "node_modules", ".astro", "dist", "__pycache__", "quality"}
EXTS = {".md", ".mjs", ".js", ".ts", ".astro", ".json", ".jsonc", ".yml", ".yaml", ".html", ".css", ".py", ".sh", ".toml", ".sql"}

def main() -> int:
    hits = []
    for p in ROOT.rglob("*"):
        if not p.is_file() or any(part in SKIP_DIRS for part in p.parts):
            continue
        if p.suffix not in EXTS and p.name not in {"NOTICE", "LICENSE"}:
            continue
        if p.name == "check_dashes.py" or ("bad" in p.parts and "fixture" in p.parts):
            continue
        txt = p.read_text(encoding="utf-8", errors="ignore")
        for idx, line in enumerate(txt.splitlines(), 1):
            if "\u2014" in line or " \u2013 " in line:
                hits.append(f"{p.relative_to(ROOT)}:{idx}")
    if hits:
        print("Dash check failed:", ", ".join(hits), file=sys.stderr)
        return 1
    print("check_dashes: 0 finding(s)")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
