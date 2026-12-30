#!/usr/bin/env python3
"""
Panel Maker Studio launcher.

Run this from the project folder:

    python main.py

Why this exists:
Opening dist/public/index.html directly will not run the Vite/Express app
server, so API routes, generated assets, and app routing can break. This
launcher starts the proper local server and opens the app in your browser.
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import webbrowser
from pathlib import Path


def npm_command() -> str:
    return "npm.cmd" if os.name == "nt" else "npm"


def node_command() -> str:
    return "node.exe" if os.name == "nt" else "node"


def run_checked(command: list[str], cwd: Path) -> None:
    print(f"> {' '.join(command)}", flush=True)
    subprocess.run(command, cwd=cwd, check=True)


def main() -> int:
    parser = argparse.ArgumentParser(description="Launch the Panel Maker Studio comic/manga maker.")
    parser.add_argument(
        "--prod",
        action="store_true",
        help="Build and run the production server instead of the dev server.",
    )
    parser.add_argument(
        "--no-browser",
        action="store_true",
        help="Start the server without opening a browser window.",
    )
    parser.add_argument(
        "--skip-install",
        action="store_true",
        help="Skip dependency installation even if node_modules is missing.",
    )
    args = parser.parse_args()

    root = Path(__file__).resolve().parent
    package_json = root / "package.json"

    if not package_json.exists():
        print("Could not find package.json in the Panel Maker Studio folder.")
        return 1

    if shutil.which(npm_command()) is None:
        print("npm was not found. Install Node.js first: https://nodejs.org/")
        return 1

    if shutil.which(node_command()) is None:
        print("node was not found. Install Node.js first: https://nodejs.org/")
        return 1

    if not args.skip_install and not (root / "node_modules").exists():
        print("node_modules not found, installing dependencies first.")
        run_checked([npm_command(), "ci"], root)

    if args.prod:
        run_checked([npm_command(), "run", "build"], root)
        command = [node_command(), "dist/index.cjs"]
        env = {**os.environ, "NODE_ENV": "production"}
    else:
        command = [node_command(), "--import", "tsx", "server/index.ts"]
        env = {**os.environ, "NODE_ENV": "development"}

    print("\nStarting Panel Maker Studio...", flush=True)
    process = subprocess.Popen(
        command, cwd=root, env=env, stdout=subprocess.PIPE, encoding="utf-8", errors="replace"
    )

    try:
        # The server may choose a different port if the preferred one is busy.
        open_browser = not args.no_browser
        assert process.stdout is not None
        for line in process.stdout:
            print(line, end="", flush=True)
            if open_browser and "[express] serving on http://" in line:
                url = line.split("serving on ", 1)[1].strip()
                webbrowser.open(url.replace("http://0.0.0.0:", "http://127.0.0.1:"))
                open_browser = False
        return process.wait()
    except KeyboardInterrupt:
        print("\nStopping Panel Maker Studio...")
        process.terminate()
        try:
            process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            process.kill()
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
