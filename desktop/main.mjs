// Helix desktop: the web app in a window of its own. It adds the things a browser tab cannot — a
// dock/taskbar icon with an unread badge, one instance only, links opening in the real browser — and
// takes nothing away: the page runs sandboxed exactly as it does in a browser, from the same server.
import { app, BrowserWindow, Menu, desktopCapturer, session, shell, dialog } from "electron";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { appOrigin, isInApp, mayGrant, mayOpenExternally, webPreferences } from "./policy.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** The server to show: HELIX_URL, then --url=…, then app-config.json (written at build time). */
function configuredAddress() {
  const flag = process.argv.find((arg) => arg.startsWith("--url="))?.slice(6);
  if (process.env.HELIX_URL) return process.env.HELIX_URL;
  if (flag) return flag;
  try { return JSON.parse(readFileSync(join(here, "app-config.json"), "utf8")).url; } catch { return undefined; }
}

const origin = appOrigin(configuredAddress());
if (!origin) {
  app.whenReady().then(() => {
    dialog.showErrorBox("Helix", "No server address is set. Start with HELIX_URL=https://your-server, or build with an app-config.json.");
    app.quit();
  });
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let win;
  const open = () => {
    win = new BrowserWindow({ width: 1280, height: 860, minWidth: 900, minHeight: 600, show: false, title: "Helix", webPreferences: { ...webPreferences } });
    win.once("ready-to-show", () => win.show());
    // Links that leave the app open in the browser; the window never navigates away from its own server.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (mayOpenExternally(url) && !isInApp(url, origin)) void shell.openExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (event, url) => {
      if (isInApp(url, origin)) return;
      event.preventDefault();
      if (mayOpenExternally(url)) void shell.openExternal(url);
    });
    // The page's title carries the unread count ("(3) Helix"); show it as the badge.
    win.webContents.on("page-title-updated", (_event, title) => {
      const count = Number(/^\((\d+)\)/.exec(title)?.[1] ?? 0);
      app.setBadgeCount(count);
    });
    void win.loadURL(origin);
  };

  app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    const ses = session.defaultSession;
    ses.setPermissionRequestHandler((contents, permission, callback) => callback(mayGrant(permission, contents.getURL(), origin)));
    ses.setPermissionCheckHandler((contents, permission) => mayGrant(permission, contents?.getURL() ?? "", origin));
    // Screen sharing: the system's own picker decides what is shared; where there is none, the first screen.
    ses.setDisplayMediaRequestHandler(async (request, callback) => {
      if (!isInApp(request.securityOrigin ?? "", origin)) return callback({});
      const sources = await desktopCapturer.getSources({ types: ["screen", "window"] });
      callback(sources[0] ? { video: sources[0] } : {});
    }, { useSystemPicker: true });
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
    ]));
    open();
    app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) open(); });
  });
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
}
