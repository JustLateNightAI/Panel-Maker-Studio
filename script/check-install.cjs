// Both source launchers use exit 0 for ready, 1 for npm ci and 2 for an
// incompatible runtime. Check Node-API before loading any native code.
const { existsSync } = require("node:fs");
if (Number(process.versions.napi || 0) < 10) process.exit(2);
if (!existsSync("node_modules/.package-lock.json")) process.exit(1);

try {
  const locked = require("../package-lock.json").packages["node_modules/better-sqlite3"];
  const installed = require("better-sqlite3/package.json");
  if (installed.version !== locked.version) process.exit(1);
  require.resolve("tsx");
  require.resolve("vite");
  require("better-sqlite3")(":memory:").close();
} catch {
  // A failed installation or a copied node_modules may have no usable binding.
  process.exit(1);
}
