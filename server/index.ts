import "dotenv/config";
import express, { Response, NextFunction } from 'express';
import type { Request } from 'express';
import { registerRoutes } from "./routes";
import { serveStatic } from "./static";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { join } from "node:path";

const app = express();
const httpServer = createServer(app);

app.use(express.json({ limit: "100mb" }));
app.use(express.urlencoded({ extended: false, limit: "100mb" }));

export function log(message: string, source = "express") {
  const formattedTime = new Date().toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });

  console.log(`${formattedTime} [${source}] ${message}`);
}

app.use((req, res, next) => {
  const start = Date.now();
  const path = req.path;
  res.on("finish", () => {
    const duration = Date.now() - start;
    if (path.startsWith("/api")) {
      // Response bodies can contain private artwork, prompts and connection details.
      log(`${req.method} ${path} ${res.statusCode} in ${duration}ms`);
    }
  });

  next();
});

(async () => {
  await registerRoutes(httpServer, app);

  app.use((err: any, _req: Request, res: Response, next: NextFunction) => {
    const status = err.status || err.statusCode || 500;
    const message = err.message || "Internal Server Error";

    console.error("Internal Server Error:", err);

    if (res.headersSent) {
      return next(err);
    }

    return res.status(status).json({ message });
  });

  // importantly only setup vite in development and after
  // setting up all the other routes so the catch-all route
  // doesn't interfere with the other routes
  if (process.env.NODE_ENV === "production") {
    serveStatic(app);
  } else {
    const { setupVite } = await import("./vite");
    await setupVite(httpServer, app);
  }

  // Serve the app on the port specified in the environment variable PORT
  // (default 5000). This serves both the API and the client.
  //
  // Keep the unauthenticated studio local by default. ComfyUI can still be
  // reached on another machine through the URL configured in Settings.
  const preferredPort = parseInt(process.env.PORT || "5000", 10);
  const host = process.env.HOST || "127.0.0.1";

  // If the preferred port is already taken, walk forward to the next free
  // port instead of crashing. Bounded so a fully-saturated range can't loop
  // forever. Only EADDRINUSE triggers a retry — every other listen error is
  // surfaced normally.
  const MAX_PORT_ATTEMPTS = 20;

  const listenOnPort = (port: number, attemptsLeft: number) => {
    const onListening = () => {
      httpServer.removeListener("error", onError);
      const address = httpServer.address();
      const boundPort = address && typeof address !== "string" ? address.port : port;
      const localHost = host === "0.0.0.0" ? "127.0.0.1" : host === "::" ? "::1" : host;
      const url = `http://${localHost.includes(":") ? `[${localHost}]` : localHost}:${boundPort}`;
      log(`serving on ${url}`);
      if (process.platform === "win32" && process.argv.includes("--open")) {
        // Use the Windows URL handler only after the actual port is known.
        const system = join(process.env.SystemRoot || "C:\\Windows", "System32");
        execFile(join(system, "rundll32.exe"), ["url.dll,FileProtocolHandler", url], { windowsHide: true }, (error) => {
          if (error) log(`Could not open your browser. Open ${url} manually.`);
        });
      }
    };
    const onError = (err: NodeJS.ErrnoException) => {
      httpServer.removeListener("listening", onListening);
      if (err.code === "EADDRINUSE" && attemptsLeft > 1) {
        const nextPort = port + 1;
        log(`port ${port} in use, trying ${nextPort}...`);
        listenOnPort(nextPort, attemptsLeft - 1);
        return;
      }
      if (err.code === "EADDRINUSE") {
        log(
          `no free port found in range ${preferredPort}-${port} (tried ${MAX_PORT_ATTEMPTS})`,
        );
      }
      throw err;
    };

    httpServer.once("listening", onListening);
    httpServer.once("error", onError);
    httpServer.listen({
      port,
      host,
    });
  };

  listenOnPort(preferredPort, MAX_PORT_ATTEMPTS);
})();
