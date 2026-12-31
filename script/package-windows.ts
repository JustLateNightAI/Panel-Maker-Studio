import { createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import Database from "better-sqlite3";
import JSZip from "jszip";

if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error("Build the portable ZIP with Windows x64 Node.js so the runtime and SQLite binary match.");
}
if (Number(process.versions.napi || 0) < 10) throw new Error("Use Node.js 22.14+ with Node-API 10 or newer.");
new Database(":memory:").close();

const zip = new JSZip();
const app = zip.folder("Panel Maker Studio")!;
const nodeDir = dirname(process.execPath);
const nodeLicense = ["LICENSE", "LICENSE.txt"].map((file) => join(nodeDir, file)).find(existsSync);
if (!nodeLicense) throw new Error("Use the official Node.js Windows ZIP with its LICENSE alongside node.exe.");
app.file("runtime/node.exe", readFileSync(process.execPath));
app.file("runtime/LICENSE", readFileSync(nodeLicense));
app.file("run.bat", readFileSync("run.bat", "utf8").replace(/\r?\n/g, "\r\n"));

// Only package the fresh build and its runtime files. Never copy the workspace.
function add(path: string) {
  if (statSync(path).isDirectory()) {
    for (const name of readdirSync(path)) add(`${path}/${name}`);
  } else {
    app.file(path, readFileSync(path));
  }
}
for (const path of [
  "dist", "migrations", "LICENSE", "README.md", "docs/studio.jpg", "shared/models.ts", ".env.example",
]) add(path);

// The server bundle leaves the native SQLite module and dotenv external.
const modules = {
  "better-sqlite3": ["lib", "prebuilds/win32-x64.node"],
  "dotenv": ["config.js", "lib"],
};
for (const [name, paths] of Object.entries(modules)) {
  for (const path of ["package.json", ...paths]) add(`node_modules/${name}/${path}`);
}

// Retain notices for bundled client and server packages as well as external modules.
const lock = JSON.parse(readFileSync("package-lock.json", "utf8"));
const notices: string[] = [];
for (const path of Object.keys(lock.packages).sort()) {
  const pkg = lock.packages[path];
  if (!path || pkg.dev || !existsSync(path)) continue;
  const name = path.split("node_modules/").at(-1);
  notices.push(`${name} ${pkg.version} (${pkg.license ?? "see below"})`);
  for (const file of readdirSync(path, { withFileTypes: true })) {
    if (file.isFile() && /^(licen[cs]e|copying|notice)([.-]|$)/i.test(file.name)) {
      notices.push(readFileSync(join(path, file.name), "utf8"));
    }
  }
}
app.file("THIRD-PARTY-NOTICES.txt", notices.join("\n\n"));

mkdirSync("releases", { recursive: true });
const output = "releases/panel-maker-studio-windows-x64.zip";
pipeline(zip.generateNodeStream({ compression: "DEFLATE" }), createWriteStream(`${output}.tmp`))
  .then(() => {
    renameSync(`${output}.tmp`, output);
    console.log(`Created ${output}`);
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
