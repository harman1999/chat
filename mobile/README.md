# Helix mobile (iOS and Android)

A Capacitor shell that shows your server, like the desktop app: the page runs from your server, so every server-side rule applies and updates arrive without a store release.

    cd mobile && npm install
    HELIX_URL=https://chat.example.com npm run configure
    npm run add:ios      # on a Mac with Xcode
    npm run add:android  # needs Android Studio
    npm run sync

Then open the project in Xcode / Android Studio to run it on a device and to archive for the stores.

**The Android app from CI asks which server to open** (it is built with `HELIX_ALLOWED_HOSTS`, below): set the repository variable `HELIX_ALLOWED_HOSTS` to your domains; without it the debug app accepts any server. A build made with only `HELIX_URL`, or the saved `capacitor.config.json` (which names `chat.example.com`, a placeholder), opens that one server directly and never asks.

CI builds an unsigned debug app for Android on every push (the `android` job in `.github/workflows/ci.yml`; the APK is kept as a build artifact for a week), so the project is known to compile. That job is the only proof so far: nothing has run on a phone. Not built here: the production server has no JDK or Android SDK, and iOS needs a Mac.

**Many companies, one app (server list).** By default the app shows the one server it is built for. To let people hold several (a person at a company with many Helix servers, or one app for all your companies), build it with a list of the servers or domains it may open:

    HELIX_ALLOWED_HOSTS="*.yourcompany.com, chat.other.org" HELIX_URL=https://chat.yourcompany.com npm run configure

`HELIX_ALLOWED_HOSTS` takes host names and `*.domain` patterns (no `https://`, no path), separated by commas or spaces; `HELIX_URL` is then optional and is the server in the list from the start. The app then opens a small launcher of its own: it opens the server used last (or its only one) straight away; with none it asks for an address, accepting only `https` addresses (or localhost for testing) that the list covers, and says which it may open if you type another. Inside the app, **Settings → Preferences → This app** shows which server it is connected to ("Connected to https://…") and has **Switch server**, which comes back to the list to open another, add one or remove one (only from the list; nothing on the server is touched). The list is kept on the phone. The same list is what the app may navigate to at all (`allowNavigation`): a link inside a company's page cannot replace the app with another site. **`*` as the only entry means any server and switches that lock off**, so a link in a page could take the app anywhere: use it only if that is what you want. A server must be on the list when the app is built; for a new company, add it and build again (or use a pattern that already covers it). On iOS, Apple's own app-bound domain list holds only 10 names and no patterns, so a multi-server build turns that option off and relies on the navigation list above.
Tested: the page that does this (`tests/e2e/mobile-launcher.spec.ts`: opens the server it was built for, adds one without typing https://, remembers the last, refuses addresses that are not https or not on the list, removes one) and the build (`tests/unit/mobile-allowed.test.ts`) in a real browser, and the Settings section (`tests/e2e/native-server.spec.ts`). **Not tested: on a phone.** Nothing in this folder has run on a device, so two assumptions are unverified: that Capacitor enforces `allowNavigation` for pages loaded from a server when no `server.url` is set (the usual way a launcher works), and that the Capacitor object is available to the server's pages inside the app (the push notification code already relies on that).

Refuses any address that is not `https` (localhost excepted for testing); the app may navigate only within your server's host; Android debugging and mixed content are off.

Needs from you (not in this repository): an Apple Developer account and a Google Play developer account, signing keys and store listings (icons, screenshots, privacy details), and — for notifications while the app is closed — Firebase (Android) and APNs (iOS) credentials wired to the push provider. Web push already works in the browser. Phone push is wired to the server (2026-12-09): inside the app the page asks permission once signed in, gets the phone's Firebase token and posts it to `/api/v1/users/me/devices`; the server sends through Firebase Cloud Messaging (HTTP v1) when `FCM_SERVICE_ACCOUNT_FILE` points at the project's service-account JSON (iPhone too: Firebase hands the message to Apple with the APNs key you upload in the Firebase console). Tapping a notification opens its conversation. Tested against a stand-in Firebase; not yet tried on a real phone. Steps for you: create the Firebase project, add the Android and iOS apps (the identifier you set as `HELIX_APP_ID` in `.env`), put `google-services.json` / `GoogleService-Info.plist` into the native projects after `npm run add:android` / `add:ios`, upload the APNs key, and set `FCM_SERVICE_ACCOUNT_FILE` on the server.
Not done here: nothing in this folder has been run on a device or built; the native projects are generated by `cap add` on a machine with the SDKs.
