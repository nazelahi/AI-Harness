import "dotenv/config";
import http from "node:http";
import { createApp, attachWebSocket } from "./server/app.ts";
import { Settings } from "./server/config.ts";
import { Engine } from "./server/engine.ts";
import { closeDb } from "./server/db.ts";
import { redactSecrets } from "./server/secrets.ts";

const PORT = Number(process.env.PORT) || 3000;
const isCloudRun = Boolean(process.env.K_SERVICE || process.env.K_REVISION || process.env.K_CONFIGURATION);
const isProd = process.env.NODE_ENV === "production" || (isCloudRun && process.env.NODE_ENV !== "development");
const rawHost = process.env.BIND_HOST?.trim();
const HOST =
  (isCloudRun || isProd) && (!rawHost || rawHost === "127.0.0.1" || rawHost === "localhost" || rawHost === "::1")
    ? "0.0.0.0"
    : rawHost || "127.0.0.1";

function formatFatal(err: unknown): string {
  const raw = err instanceof Error ? err.stack || err.message : String(err);
  return redactSecrets(raw);
}

async function main() {
  const settings = new Settings();
  const engine = new Engine(settings);

  const { app, auth } = createApp(engine, { serveFrontend: isProd });

  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  const server = http.createServer(app);
  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;
  server.requestTimeout = 120_000;
  attachWebSocket(server, engine, auth);

  await new Promise<void>((resolve) => {
    server.listen(PORT, HOST, () => {
      console.log(`AI Harness listening on http://${HOST}:${PORT}`);
      resolve();
    });
  });

  engine.start().catch((err) => {
    console.error("Engine startup error:", formatFatal(err));
  });

  let shuttingDown = false;
  const shutdown = (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    try {
      engine.stop();
    } catch (err) {
      console.error("Engine stop error:", formatFatal(err));
    }
    const finish = () => {
      try {
        closeDb();
      } catch {
        // ignore close errors during shutdown
      }
      process.exit(exitCode);
    };
    server.close(finish);
    if (typeof (server as any).closeAllConnections === "function") {
      try {
        (server as any).closeAllConnections();
      } catch {
        // ignore
      }
    }
    setTimeout(finish, 2000).unref();
  };

  process.on("unhandledRejection", (reason) => {
    const msg = formatFatal(reason);
    console.error("Unhandled promise rejection:", msg);
    try {
      engine.recordDiagnostic("halt", "error", `Unhandled promise rejection: ${msg.slice(0, 300)}`);
    } catch {
      // ignore diagnostic write failure
    }
  });
  process.on("uncaughtException", (err) => {
    const msg = formatFatal(err);
    console.error("Uncaught exception:", msg);
    try {
      engine.recordDiagnostic("halt", "critical", `Uncaught exception: ${msg.slice(0, 300)}`);
    } catch {
      // ignore diagnostic write failure
    }
    shutdown(1);
  });

  process.once("SIGINT", () => shutdown(0));
  process.once("SIGTERM", () => shutdown(0));
}

main().catch((err) => {
  console.error(formatFatal(err));
  process.exit(1);
});
