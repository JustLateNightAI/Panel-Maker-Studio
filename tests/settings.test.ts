import assert from "node:assert/strict";
import { once } from "node:events";
import { cpSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import express from "express";
import { appSettings } from "../shared/schema";

test("a fresh studio accepts ComfyUI alone and filters obsolete settings from older databases", async (t) => {
  // Storage resolves the database, migrations and assets relative to the working
  // directory at import time. Never open the developer's database during tests.
  const root = process.cwd();
  const scratch = mkdtempSync(join(tmpdir(), "panel-settings-"));
  t.after(() => {
    process.chdir(root);
    // Windows can briefly hold the directory open after SQLite closes.
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 });
  });
  cpSync(join(root, "migrations"), join(scratch, "migrations"), { recursive: true });
  process.chdir(scratch);
  const { db } = await import("../server/storage");
  const { registerRoutes } = await import("../server/routes");
  const app = express();
  app.use(express.json());
  const server = createServer(app);
  try {
    await registerRoutes(server, app);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}/api`;
    const getSettings = async () => (await fetch(`${base}/settings`)).json();
    assert.deepEqual(await getSettings(), { comfyUrl: "http://127.0.0.1:8188" });
    const comics = await (await fetch(`${base}/comics`)).json();
    assert.equal(comics.length, 1);

    const settings = { comfyUrl: "http://example.test:8188", animaClip: "encoder.safetensors" };
    const old = { ...settings, obsoleteServiceUrl: "http://unused.test" };
    db.insert(appSettings).values({ key: "endpoints", value: JSON.stringify(old) }).run();
    assert.deepEqual(await getSettings(), settings);

    const saved = await fetch(`${base}/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...old, comfyUrl: " example.test:8188/ " }),
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(await saved.json(), settings);
    assert.deepEqual(JSON.parse(db.select().from(appSettings).get()!.value), settings);
    const missing = await fetch(`${base}/unknown`, { method: "POST" });
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get("content-type") ?? "", /application\/json/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.$client.close();
  }
});
