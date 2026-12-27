import { app, BrowserWindow, shell } from "electron";
import http from "node:http";
import path from "node:path";
import type { Engine as EngineType } from "../server/engine.ts";

let mainWindow: BrowserWindow | null = null;
let server: http.Server | null = null;
let engine: EngineType | null = null;
let closeDbFn: (() => void) | null = null;
let viteServer: { close: () => Promise<void> } | null = null;
let serverUrl = "";

app.setName("AI Harness");
// Set the data dir before any server module loads, because some read it at import time.
process.env.CALIBRAIN_DATA_DIR = app.getPath("userData");

async function startBackend(): Promise<string> {
  process.env.CALIBRAIN_DATA_DIR = app.getPath("userData");
  const [{ createApp, attachWebSocket }, { Settings }, { closeDb }, { Engine }, { registerElectronSecrets }] =
    await Promise.all([
      import("../server/app.ts"),
      import("../server/config.ts"),
      import("../server/db.ts"),
      import("../server/engine.ts"),
      import("./secretsBackend.ts"),
    ]);
  closeDbFn = closeDb;
  // Keychain-backed credential encryption must be registered before any vault access.
  registerElectronSecrets(process.env.CALIBRAIN_DATA_DIR);
  if (app.isPackaged) {
    process.env.NODE_ENV = "production";
  }

  const settings = new Settings();
  engine = new Engine(settings);

  const isProd = app.isPackaged || process.env.NODE_ENV === "production";
  const distDir = path.join(app.getAppPath(), "dist");
  const { app: expressApp, auth } = createApp(engine, { serveFrontend: isProd, distDir });

  if (!isProd) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    viteServer = vite;
    expressApp.use(vite.middlewares);
  }

  server = http.createServer(expressApp);
  server.keepAliveTimeout = 60_000;
  server.headersTimeout = 65_000;
  server.requestTimeout = 120_000;
  attachWebSocket(server, engine, auth);

  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", () => resolve());
  });

  engine.start().catch((err) => {
    console.error("Engine startup error:", err);
  });

  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 3000;
  return `http://127.0.0.1:${port}`;
}

function createWindow(url: string) {
  const isMac = process.platform === "darwin";
  const isWin = process.platform === "win32";

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    title: "AI Harness",
    backgroundColor: "#00232c",
    ...(isMac
      ? {
          titleBarStyle: "hiddenInset" as const,
          trafficLightPosition: { x: 14, y: 14 },
        }
      : isWin
        ? {
            titleBarStyle: "hidden" as const,
            titleBarOverlay: {
              color: "#002b36",
              symbolColor: "#eee8d5",
              height: 41,
            },
          }
        : {}),
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      zoomFactor: 0.8,
    },
  });

  // The renderer may only ever display the local harness origin. Deny in-window
  // navigation elsewhere, webview attachment, and every web permission request.
  const allowedOrigin = new URL(url).origin;
  mainWindow.webContents.on("will-navigate", (event, targetUrl) => {
    try {
      if (new URL(targetUrl).origin !== allowedOrigin) event.preventDefault();
    } catch {
      event.preventDefault();
    }
  });
  mainWindow.webContents.on("will-attach-webview", (event) => event.preventDefault());
  mainWindow.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));

  const syncFullscreenClass = (fs: boolean) => {
    mainWindow?.webContents
      .executeJavaScript(`document.documentElement.classList.toggle("electron-fullscreen", ${fs});`)
      .catch(() => {});
  };

  mainWindow.on("enter-full-screen", () => syncFullscreenClass(true));
  mainWindow.on("leave-full-screen", () => syncFullscreenClass(false));
  let loadRetries = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  mainWindow.webContents.on("did-finish-load", () => {
    loadRetries = 0;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    syncFullscreenClass(mainWindow?.isFullScreen() ?? false);
  });
  mainWindow.webContents.on("did-fail-load", (_event, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || !mainWindow || mainWindow.isDestroyed()) return;
    if (loadRetries < 3) {
      loadRetries++;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = setTimeout(() => {
        retryTimer = null;
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.loadURL(url);
      }, 1000 * loadRetries);
      return;
    }
    const safeDesc = String(errorDescription || "Failed to load application").replace(/[<>&"]/g, "");
    const html = `<!doctype html><html><body style="background:#0b0f14;color:#e5e7eb;font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="text-align:center;max-width:420px;padding:24px"><h2 style="margin:0 0 8px">Unable to reach local server</h2><p style="color:#9ca3af;margin:0">${safeDesc}</p></div></body></html>`;
    mainWindow.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  });

  mainWindow.loadURL(url);

  mainWindow.webContents.setWindowOpenHandler(({ url: targetUrl }) => {
    try {
      const parsed = new URL(targetUrl);
      if (parsed.protocol === "https:" || parsed.protocol === "http:") {
        shell.openExternal(parsed.toString());
      }
    } catch {
      // ignore malformed URLs
    }
    return { action: "deny" };
  });

  mainWindow.on("closed", () => {
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = null;
    }
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  try {
    serverUrl = await startBackend();
    createWindow(serverUrl);
  } catch (err) {
    console.error("Failed to start AI Harness:", err);
    app.quit();
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverUrl) {
      createWindow(serverUrl);
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  engine?.stop();
  let dbClosed = false;
  const finishClose = () => {
    if (dbClosed) return;
    dbClosed = true;
    closeDbFn?.();
  };
  if (viteServer) {
    const v = viteServer;
    viteServer = null;
    void v.close().catch(() => {});
  }
  if (server && typeof server.close === "function") {
    server.close(finishClose);
    if (typeof (server as any).closeAllConnections === "function") {
      try {
        (server as any).closeAllConnections();
      } catch {
        // ignore
      }
    }
    const t = setTimeout(finishClose, 1500);
    t.unref?.();
  } else {
    finishClose();
  }
});
