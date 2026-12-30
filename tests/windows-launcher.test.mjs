import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import JSZip from "jszip";

const windows = { skip: process.platform !== "win32" };
test("run.bat installs dependencies from source and starts the studio", windows, () => verifyLaunch(false));
test("the portable ZIP starts without installing dependencies", windows, () => verifyLaunch(true));

async function verifyLaunch(portable) {
  const scratch = mkdtempSync(join(tmpdir(), "panel-launch-"));
  const app = join(scratch, "Panel Maker Studio");
  const busy = createServer();
  let child;
  try {
    if (portable) {
      const zip = await JSZip.loadAsync(readFileSync("releases/panel-maker-studio-windows-x64.zip"));
      for (const entry of Object.values(zip.files)) {
        if (entry.dir) continue;
        assert.ok(entry.name.startsWith("Panel Maker Studio/"));
        const file = join(scratch, entry.name);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, await entry.async("nodebuffer"));
      }
      assert.ok(!existsSync(join(app, "data.db")));
    } else {
      // Exercise a clean extraction without copying any local database or artwork.
      for (const entry of [
        "brand", "client", "migrations", "server", "shared", "package.json",
        "package-lock.json", "run.bat", "tsconfig.json", "vite.config.ts",
        "postcss.config.js", "tailwind.config.ts",
      ]) {
        cpSync(entry, join(app, entry), { recursive: true });
      }
    }
    busy.listen(0, "127.0.0.1");
    await once(busy, "listening");
    const port = busy.address().port;
    child = spawn("cmd.exe", ["/d", "/c", 'call "Panel Maker Studio\\run.bat" --no-browser'], {
      cwd: scratch,
      windowsVerbatimArguments: true,
      stdio: ["ignore", "pipe", "inherit"],
      env: { ...process.env, HOST: "127.0.0.1", PORT: String(port) },
    });
    const url = await new Promise((resolve, reject) => {
      const lines = createInterface({ input: child.stdout });
      lines.on("line", (line) => {
        console.log(line);
        const ready = line.match(/\[express\] serving on (http:\/\/127\.0\.0\.1:\d+)/);
        if (ready) resolve(new URL(ready[1]));
      });
      child.once("error", reject);
      child.once("exit", (code) => reject(new Error(`run.bat exited early with code ${code}`)));
      setTimeout(() => reject(new Error("Timed out starting Panel Maker")), 180_000).unref();
    });
    assert.equal(url.hostname, "127.0.0.1");
    assert.notEqual(Number(url.port), port);
    assert.match(await (await fetch(url)).text(), /Panel Maker Studio/);
    const settings = await fetch(new URL("/api/settings", url));
    assert.equal((await settings.json()).comfyUrl, "http://127.0.0.1:8188");
    assert.ok(existsSync(join(app, "data.db")));
    assert.equal(existsSync(join(app, "node_modules", ".package-lock.json")), !portable);
  } finally {
    busy.close();
    if (child?.pid && child.exitCode === null) {
      spawnSync("taskkill.exe", ["/PID", String(child.pid), "/T", "/F"]);
    }
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  }
}
