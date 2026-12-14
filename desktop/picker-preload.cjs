// The whole bridge the "Add server" page gets: add an address, or cancel. The page is local (add-server.html); the servers'
// own pages are never given this.
// A sandboxed preload script is plain CommonJS: it cannot use import.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("helixServers", {
  add: (address) => ipcRenderer.invoke("servers:add", String(address)),
  cancel: () => ipcRenderer.invoke("servers:cancel"),
});
