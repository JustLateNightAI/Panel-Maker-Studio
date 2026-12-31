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


def check_install(root: Path) -> int:
    command = [node_command(), "script/check-install.cjs"]
    status = subprocess.run(command, cwd=root).returncode
    # An older default Node can coexist with the project's version under nvm.
    # Only change PATH for this launcher and the processes it starts.
    if status == 2 and os.name != "nt" and os.environ.get("NVM_DIR"):
        versions = Path(os.environ["NVM_DIR"]) / "versions" / "node"
        major = (root / ".nvmrc").read_text().strip()
        candidates = [
            p for p in versions.glob(f"v{major}.*")
            if all(part.isdigit() for part in p.name[1:].split(".")) and (p / "bin/node").is_file()
        ]
        for version in sorted(candidates, key=lambda p: tuple(map(int, p.name[1:].split("."))), reverse=True):
            bin_dir = version / "bin"
            status = subprocess.run([str(bin_dir / "node"), command[1]], cwd=root).returncode
            if status in (0, 1):
                print(f"Using {version.name} from nvm for Panel Maker Studio.")
                os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ["PATH"]
                break
    return status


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
        help="Skip dependency installation even if the local install is incomplete.",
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

    status = check_install(root)
    if status not in (0, 1):
        print("Panel Maker Studio needs Node.js 22.14+, 24 or 26 with npm.")
        return 1
    if status == 1 and not args.skip_install:
        print("Installing Panel Maker Studio dependencies.")
        run_checked([npm_command(), "ci", "--ignore-scripts", "--include=dev", "--include=optional"], root)
        if check_install(root) != 0:
            print("Studio could not load its dependencies. Check your Node.js installation.")
            return 1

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
