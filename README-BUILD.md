# MedMaint Pro – Android app: how to build the APK (one time)

You need a Windows/Mac/Linux computer with internet for this one-off build.

## Install once
1. **Node.js 18 or newer** – https://nodejs.org (LTS)
2. **Android Studio** – https://developer.android.com/studio (accept the default SDK install)

## Build
Open a terminal in this `mobile` folder and run:

    npm install
    npx cap add android
    npx cap sync android

Then:

    npx cap open android

Android Studio opens. Wait for "Gradle sync" to finish (first time takes several minutes), then:

**Build ▸ Build Bundle(s) / APK(s) ▸ Build APK(s)**

When it finishes click **locate**. The file is `app-debug.apk`.

## Install on the phones
Copy `app-debug.apk` to the phone (USB, WhatsApp document, Google Drive), open it and allow
"Install unknown apps" when asked. Do this on every site phone.

## Camera permission (needed for scanning and photos)
After `npx cap add android`, open `android/app/src/main/AndroidManifest.xml` and make sure these lines
are inside `<manifest>` (above `<application>`):

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.CAMERA" />
    <uses-feature android:name="android.hardware.camera" android:required="false" />

Also add `android:usesCleartextTraffic="true"` to the `<application ...>` tag (the hospital server
runs on the local network over http).

## First use on the phone
1. Connect to the hospital WiFi.
2. Open **MedMaint Pro**, type the server address (the same one the web app uses, e.g. `192.168.100.14:8300`), username and password.
3. The app downloads your equipment, work orders and PMs. From now on it works with no signal.
4. Before leaving the hospital WiFi, tap **Sync now** so you carry the latest jobs.

## Updating the app
If the app code changes: replace this folder, run `npx cap sync android`, rebuild the APK, install over the old one.
Data on the phone is kept.

---
# Option B: let GitHub build the APK (no Android Studio needed)
See `GITHUB-BUILD.md`.
