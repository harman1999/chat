// Helix desktop: the web app in a window of its own. It adds the things a browser tab cannot — a
// dock/taskbar icon with an unread badge, one instance only, links opening in the real browser — and
// takes nothing away: the page runs sandboxed exactly as it does in a browser, from the same server.
//
// Many companies, one app: the Servers menu lists the servers added to this app, shows which one the window is connected to
// (in the menu and in the window title), switches between them and adds or removes one. The window still shows only ONE
// server's origin at a time, under the same rules as before (https only, nothing from the page reaches Node or this list).
import { app, BrowserWindow, Menu, desktopCapturer, dialog, ipcMain, session, shell } from "electron";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { appOrigin, isInApp, mayGrant, mayOpenExternally, webPreferences } from "./policy.mjs";
import { addServer, parseServers, removeServer, serverLabel, startingServer, windowTitle } from "./servers.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** An address given on purpose: HELIX_URL, then --url=… . */
function explicitAddress() {
  const flag = process.argv.find((arg) => arg.startsWith("--url="))?.slice(6);
  return process.env.HELIX_URL || flag || undefined;
}
/** The address the app was built for (app-config.json, written at build time). */
function builtAddress() {
  try { return JSON.parse(readFileSync(join(here, "app-config.json"), "utf8")).url; } catch { return undefined; }
}

const storePath = () => join(app.getPath("userData"), "servers.json");
function readStore() {
  try { return parseServers(readFileSync(storePath(), "utf8")); } catch { return { servers: [], last: null }; }
}
function writeStore(servers, last) {
  try {
    mkdirSync(dirname(storePath()), { recursive: true });
    writeFileSync(storePath(), JSON.stringify({ servers, last }, null, 2));
  } catch (error) { console.error("could not save the server list:", String(error)); }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  let servers = [];
  let origin = null; // the server the window shows now
  let win = null;
  let picker = null;

  const remember = () => writeStore(servers, origin);

  /** Rebuilds the menus: the Servers menu names the connected server in full, so it is always possible to see which one it is. */
  function buildMenu() {
    const numbered = servers.slice(0, 9);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: "appMenu" },
      {
        label: "Servers",
        submenu: [
          { label: origin ? `Connected to ${origin}` : "Not connected to a server", enabled: false },
          { type: "separator" },
          ...servers.map((address) => ({
            label: serverLabel(address),
            type: "radio",
            checked: address === origin,
            // Ctrl/Cmd+Alt+1…9: the page's own shortcuts use other combinations.
            accelerator: numbered.includes(address) ? `CmdOrCtrl+Alt+${numbered.indexOf(address) + 1}` : undefined,
            click: () => switchTo(address),
          })),
          ...(servers.length ? [{ type: "separator" }] : []),
          { label: "Add server…", click: () => openPicker() },
          { label: "Remove this server…", enabled: Boolean(origin), click: () => removeCurrent() },
        ],
      },
      { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
    ]));
  }

  function titleNow(pageTitle) {
    if (win && !win.isDestroyed() && origin) win.setTitle(windowTitle(pageTitle ?? win.webContents.getTitle(), origin));
  }

  function openMain() {
    win = new BrowserWindow({ width: 1280, height: 860, minWidth: 900, minHeight: 600, show: false, title: windowTitle("Helix", origin), webPreferences: { ...webPreferences } });
    win.once("ready-to-show", () => win.show());
    // Links that leave the app open in the browser; the window never navigates away from its own server.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (mayOpenExternally(url) && !isInApp(url, origin)) void shell.openExternal(url);
      return { action: "deny" };
    });
    // The sign-in buttons for single sign-on are links to the app's own /api/v1/auth/{sso,saml}/start, which answers with a redirect to the
    // identity provider: that one redirect, from that address, is how signing in works. Any other redirect away from the server is refused.
    let startedSignIn = false;
    const isSignInStart = (url) => { try { return /^\/api\/v1\/auth\/(sso|saml)\/start\/?$/.test(new URL(url).pathname); } catch { return false; } };
    win.webContents.on("will-navigate", (event, url) => {
      if (isInApp(url, origin)) { startedSignIn = isSignInStart(url); return; }
      event.preventDefault();
      if (mayOpenExternally(url)) void shell.openExternal(url);
    });
    // A redirect does not pass through will-navigate: refuse one that leaves the server, except the provider hop of a sign-in the person started.
    win.webContents.on("will-redirect", (event, url) => {
      if (isInApp(url, origin)) return;
      if (startedSignIn && /^https:\/\//i.test(url)) return;
      event.preventDefault();
    });
    win.webContents.on("did-navigate", (_event, url) => { if (isInApp(url, origin)) startedSignIn = false; });
    // Frames inside the page (the app has none) may not go elsewhere; the window itself is handled above.
    win.webContents.on("will-frame-navigate", (event) => { if (!event.isMainFrame && !isInApp(event.url, origin)) event.preventDefault(); });
    // The page's title carries the unread count ("(3) Helix"): shown as the badge, and in the window title with the server's name.
    win.webContents.on("page-title-updated", (event, title) => {
      event.preventDefault();
      app.setBadgeCount(Number(/^\((\d+)\)/.exec(title)?.[1] ?? 0));
      titleNow(title);
    });
    win.on("closed", () => { win = null; });
    void win.loadURL(origin);
  }

  /** Shows another server in the window (opening it if there is none). */
  function switchTo(address) {
    const next = appOrigin(address);
    if (!next || !servers.includes(next)) return;
    origin = next;
    remember();
    app.setBadgeCount(0);
    if (win && !win.isDestroyed()) {
      titleNow("Helix");
      void win.loadURL(origin);
      if (win.isMinimized()) win.restore();
      win.focus();
    } else {
      openMain();
    }
    buildMenu();
  }

  async function removeCurrent() {
    if (!origin) return;
    const gone = origin;
    const parent = win && !win.isDestroyed() ? win : undefined;
    const options = {
      type: "question",
      buttons: ["Remove", "Cancel"],
      defaultId: 1,
      cancelId: 1,
      title: "Remove server",
      message: `Remove ${serverLabel(gone)} from this app?`,
      detail: "It only leaves this list. Your account and messages on that server are not touched, and you can add it again later.",
    };
    const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    if (response !== 0) return;
    servers = removeServer(servers, gone);
    if (servers.length > 0) {
      origin = null; // switchTo needs a different server
      switchTo(servers[0]);
    } else {
      origin = null;
      writeStore(servers, null);
      buildMenu();
      openPicker();
      if (win && !win.isDestroyed()) win.close();
    }
  }

  /** The "Add server" window: local page, its own small bridge, nothing from any server in it. */
  function openPicker() {
    if (picker && !picker.isDestroyed()) { picker.focus(); return; }
    picker = new BrowserWindow({
      width: 460, height: 300, resizable: false, minimizable: false, maximizable: false, show: false,
      title: "Add a server", parent: win && !win.isDestroyed() ? win : undefined, modal: Boolean(win && !win.isDestroyed()),
      webPreferences: { ...webPreferences, preload: join(here, "picker-preload.cjs") },
    });
    picker.setMenuBarVisibility(false);
    picker.once("ready-to-show", () => picker.show());
    picker.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    picker.webContents.on("will-navigate", (event) => event.preventDefault());
    picker.on("closed", () => { picker = null; });
    void picker.loadFile(join(here, "add-server.html"));
  }

  // The only calls the picker page can make. Anything else (the server's page has no bridge at all) is refused.
  const fromPicker = (event) => Boolean(picker && !picker.isDestroyed() && event.sender === picker.webContents);
  ipcMain.handle("servers:add", (event, address) => {
    if (!fromPicker(event)) return { ok: false, reason: "denied" };
    const added = addServer(servers, address);
    if (!added.ok && added.reason !== "duplicate") return { ok: false, reason: added.reason };
    if (added.ok) servers = added.servers;
    // A server already in the list is simply switched to. The window for it opens before this one closes, so the app never has none.
    switchTo(added.origin);
    if (picker && !picker.isDestroyed()) picker.close();
    return { ok: true };
  });
  ipcMain.handle("servers:cancel", (event) => {
    if (!fromPicker(event)) return;
    picker.close();
    if (!origin && servers.length === 0 && BrowserWindow.getAllWindows().length === 0) app.quit();
  });

  app.on("second-instance", () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    const ses = session.defaultSession;
    // The page asking AND the frame asking (an embedded frame from elsewhere does not inherit what the app's page may do) must be the server's.
    ses.setPermissionRequestHandler((contents, permission, callback, details) => callback(Boolean(origin) && mayGrant(permission, contents.getURL(), origin) && mayGrant(permission, details?.requestingUrl ?? contents.getURL(), origin)));
    ses.setPermissionCheckHandler((contents, permission, requestingOrigin) => Boolean(origin) && mayGrant(permission, contents?.getURL() ?? "", origin) && mayGrant(permission, requestingOrigin ?? "", origin));
    // Screen sharing: the system's own picker decides what is shared; where there is none, the first screen.
    ses.setDisplayMediaRequestHandler(async (request, callback) => {
      if (!origin || !isInApp(request.securityOrigin ?? "", origin)) return callback({});
      const sources = await desktopCapturer.getSources({ types: ["screen", "window"] });
      callback(sources[0] ? { video: sources[0] } : {});
    }, { useSystemPicker: true });

    const store = readStore();
    servers = store.servers;
    // The address the app was built for, and one given on purpose, belong in the list too.
    for (const address of [builtAddress(), explicitAddress()]) {
      const added = addServer(servers, address);
      if (added.ok) servers = added.servers;
    }
    origin = startingServer({ servers, last: store.last, explicit: explicitAddress(), built: builtAddress() });
    buildMenu();
    if (origin) {
      remember();
      openMain();
    } else {
      openPicker(); // nothing set yet: ask which server, instead of refusing to start
    }
    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length > 0) return;
      if (origin) openMain(); else openPicker();
    });
  });
  app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
}
