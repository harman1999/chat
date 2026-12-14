// electron-builder settings. The identifier is yours, so it comes from HELIX_APP_ID (the environment, or the repository's .env),
// not from a file that gets committed.
try { process.loadEnvFile(`${__dirname}/../.env`); } catch { /* no .env here: the environment has to supply it */ }

// A .deb has to name a homepage and a maintainer. Both come from the environment too: the server address, and the contact for the package
// (HELIX_MAINTAINER_EMAIL; without one a placeholder that is not a real address, so a build never fails for want of it).
const homepage = process.env.HELIX_URL || "https://helix.invalid";
const maintainerEmail = process.env.HELIX_MAINTAINER_EMAIL || "noreply@helix.invalid";

module.exports = {
  appId: process.env.HELIX_APP_ID || "app.helix.chat",
  extraMetadata: { homepage, author: { name: "Helix", email: maintainerEmail } },
  "productName": "Helix",
  "files": [
    "main.mjs",
    "policy.mjs",
    "servers.mjs",
    "picker-preload.cjs",
    "add-server.html",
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
