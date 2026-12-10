// electron-builder settings. The identifier is yours, so it comes from HELIX_APP_ID (the environment, or the repository's .env),
// not from a file that gets committed.
try { process.loadEnvFile(`${__dirname}/../.env`); } catch { /* no .env here: the environment has to supply it */ }

module.exports = {
  appId: process.env.HELIX_APP_ID || "app.helix.chat",
  "productName": "Helix",
  "files": [
    "main.mjs",
    "policy.mjs",
    "app-config.json",
    "package.json"
  ],
  "mac": {
    "category": "public.app-category.business",
    "hardenedRuntime": true
  },
  "win": {
    "target": [
      "nsis"
    ]
  },
  "linux": {
    "target": [
      "AppImage",
      "deb"
    ],
    "category": "Network"
  }
};
