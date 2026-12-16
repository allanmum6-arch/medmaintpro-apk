# Build the APK on GitHub (no Android Studio)

## One-time setup
1. Create a free account at github.com and sign in.
2. Click **+ (top right) > New repository**. Name it `medmaint-mobile`, choose **Private**, click **Create repository**.
3. On the empty repository page click **uploading an existing file**.
4. Open the unzipped `mobile` folder on your PC. Select EVERYTHING inside it (the `www` folder, `scripts` folder, `.github` folder, `package.json`, `capacitor.config.json`, the `.md` files and `.gitignore`) and drag it into the browser page.
   - Do not upload `node_modules` or `android` (the .gitignore skips them anyway).
   - If the `.github` folder does not show on Windows, turn on View > Show > Hidden items in File Explorer.
5. Click **Commit changes**.

If the `.github` folder will not upload, create it by hand: **Add file > Create new file**, type the name
`.github/workflows/build-apk.yml` (typing the slashes creates the folders), paste in the contents of that file, then Commit.

## Get the APK
1. Open the **Actions** tab. A run called "Build Android APK" starts by itself (about 5-10 minutes).
2. When it shows a green tick, click the run. At the bottom, under **Artifacts**, download **MedMaintPro-APK** (a zip).
3. Unzip it. Inside is `app-debug.apk`. Send it to the phone and install it.

## Every update after that
Upload the changed files (for example the new `www` folder contents): **Add file > Upload files**, then Commit.
GitHub builds a new APK automatically. You can also press **Actions > Build Android APK > Run workflow**.

## If a run fails (red cross)
Click the run, click the failed step, and send me a screenshot of the red error text.
