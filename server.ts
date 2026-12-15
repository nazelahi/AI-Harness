import "dotenv/config";
import http from "node:http";
import { createApp, attachWebSocket } from "./server/app.ts";
import { Settings } from "./server/config.ts";
import { Engine } from "./server/engine.ts";
import { closeDb } from "./server/db.ts";

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.BIND_HOST?.trim() || "127.0.0.1";

async function main() {
  const settings = new Settings();
  const engine = new Engine(settings);
  await engine.start();

  const isProd = process.env.NODE_ENV === "production";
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
  attachWebSocket(server, engine, auth);

  server.listen(PORT, HOST, () => {
    console.log(`AI Harness listening on http://${HOST}:${PORT}`);
  });

  const shutdown = () => {
    engine.stop();
    server.close(() => {
      closeDb();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
