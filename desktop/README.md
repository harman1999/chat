# Helix desktop

The web app in a window of its own. It is a thin shell: the page runs sandboxed from your server exactly as in a browser (no Node, no file access), so every server-side rule still applies and updates arrive with the server.

Run against a server:

    cd desktop && npm install && HELIX_URL=https://chat.example.com npm start

Build installers (needs the signing certificates for your platforms, which are not in this repository):

    echo '{"url":"https://chat.example.com"}' > app-config.json
    npm run dist

What it does beyond a tab: one window only, an unread badge from the page title, links to other sites open in the system browser, the camera, microphone and the system screen-share picker work for calls. What it refuses: any address that is not `https` (except localhost for testing), any permission other than the few above, and any navigation away from your server.
Tested 2026-12-08: the shell was run for real (Electron 39 on a virtual display, against the production server): it opens the app, renders the sign-in page, and `npm run smoke` (`desktop/smoke.sh`) checks that the page has no `require`/`process`/Electron objects and cannot navigate to another site or a file. Not tested: a real desktop session (tray, badge, notifications, calls with a camera, the system screen-share picker), macOS and Windows.
A Linux AppImage was built and checked here (2026-12-09): `APP_BIN=dist/Helix-0.1.0.AppImage ./smoke.sh` runs the packaged app on a virtual display and applies the same checks. The `.deb` target needs `ar` (the `binutils` package) on the build machine.
**Installers for all three systems, without a Mac or Windows PC of your own:** the `Desktop apps` workflow (`.github/workflows/desktop.yml`) builds Linux (AppImage and .deb), Windows (an installer .exe) and macOS (.dmg and .zip) on GitHub's machines. In the repository on GitHub: Actions → Desktop apps → Run workflow, type your server's address, then download `helix-desktop-linux`, `-windows` or `-macos` from the finished run (kept 30 days). The main CI workflow now also builds all three on every push (artifacts `helix-desktop-linux`, `-windows`, `-macos`, kept 7 days); this one is for an installer aimed at your own server. The first run (2026-12-09) built all three successfully, and the main CI workflow has built all three on every push since (run #33, 2026-12-11, passed); they have not yet been opened on a real Windows or Mac machine. They are unsigned: Windows shows a SmartScreen "unknown publisher" warning (More info → Run anyway), and macOS says the app cannot be checked (right-click the app → Open, once). Signing removes both; it needs your certificates (below).
Not done here: code signing and notarisation (macOS), a Windows certificate, auto-update — each needs an account or certificate of yours.
