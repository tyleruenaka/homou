# Making the downloads

The Mac app is made on your own Mac, with one command. GitHub makes the ones for Windows and Linux when a version is tagged. All of them go into a draft. Nobody sees the draft, and no app updates to it, until you publish it.

## Once: what your Mac needs

Ten minutes. You need an Apple Developer account, as its account holder, and Xcode. Everything stays in the keychain of your Mac. Nothing of it goes to GitHub or into a file.

**1. The certificate**
1. Open Xcode, then **Xcode > Settings > Accounts**. Pick your account and your team, then **Manage Certificates**.
2. Click **+** at the bottom left and choose **Developer ID Application**.

Everybody who gets the app can read the name in it: it is the name of your team, so of your company if the account belongs to one.

**2. A sign-in for Apple's check**
Go to [account.apple.com](https://account.apple.com), then **Sign-In and Security > App-Specific Passwords**. Make one and call it "Homou". Then open Terminal and type this. It asks for your Apple ID, that password and your team ID, which is on [developer.apple.com/account](https://developer.apple.com/account) under **Membership details**:

```
xcrun notarytool store-credentials homou
```

Later: changing your Apple password ends this one, so make a new one and store it again. When the certificate runs out, repeat step 1. Versions that are out go on working.

## Every version

1. In the folder, with everything committed: `npm version 1.1.0`. It writes the number into the project and makes the tag. Only for the very first version, whose number is there already: `git tag -a v1.0.0 -m 1.0.0`.
2. `npm run release:mac`. It takes what is committed, builds it for Apple chips and Intel, signs it and sends it to Apple, which only looks at it. Then it checks every file like the Mac of a stranger would, and opens the app. That is 10 to 20 minutes, and longer when Apple is busy. Leave your Mac unlocked meanwhile: with a locked screen, the sign-in for Apple cannot be read. The files are in `release/1.1.0` afterwards.
3. `git push --follow-tags`. GitHub builds the others and makes the draft. Wait for the green check under **Actions**.
4. Put the Mac files into the draft: `gh release upload v1.1.0 release/1.1.0/* --clobber`. All of them: the zip files and `latest-mac.yml` are what apps update from.
5. Open the draft under **Releases**. Download your own system's file, open it, look around.
6. Click **Publish release**. Every app out there finds it within four hours and offers it.

Something wrong with a version that is out? Publish the next one with a higher number. Never change the files of a release, and never use a number twice: apps compare both.

## What has to be true so that apps find it

- The repository is public. Before that nobody can download anything.
- The version is published, not a draft, not marked as a pre-release, and it is the one GitHub calls **Latest**.
- Its tag is `v` and the number in `package.json`, and the number is higher than the one people have.
- It has `latest-mac.yml` and both zip files (Mac), `latest.yml` and the exe (Windows), `latest-linux.yml` and the AppImage (Linux), as they were built.
- The Mac app is signed by the same team as the one before. A Mac refuses any other.
- The repository still has the name it had when the app was built. `npm run release:mac` takes it from `origin`. Never give that name up: whoever gets it could send every app anything.

Until the first version is out, an app says "You have the newest version" and nothing else. It asks again every four hours, so it needs nothing from you when the repository becomes public.

## What people see the first time

| | |
|---|---|
| **Mac, signed** | "Homou is an app downloaded from the Internet. Are you sure you want to open it?" and below it "Apple checked it for malicious software and none was detected." **Open**, once. It needs macOS 13 or newer |
| **Mac, not signed** | It is not opened. **System Settings > Privacy & Security > Open Anyway** helps. New versions have to be downloaded by hand |
| **Windows** | "Windows protected your PC". **More info**, then **Run anyway**. The app is not signed for Windows, because that certificate costs money every year |
| **Linux** | The file has to be allowed to run first: right-click it, **Properties**, **Executable as Program**. Some systems need `chmod +x` instead |

## If GitHub should make the Mac app too

Not needed. It costs more: while the repository is private, a minute on their Macs counts ten times. And it takes your certificate and its password out of your keychain.

1. In Xcode, where you made the certificate: Control-click its line and choose **Export Certificate**. Save it on your Desktop as `homou.p12`, with a password you make up now.
2. In your repository: **Settings > Secrets and variables > Actions > New repository secret**. Five times, with exactly these names:

| Name | Value |
|---|---|
| `MAC_CERTIFICATE` | Open Terminal, run `base64 -i ~/Desktop/homou.p12 \| pbcopy`, then paste here |
| `MAC_CERTIFICATE_PASSWORD` | The password you made up |
| `APPLE_ID` | The email address of your Apple account |
| `APPLE_APP_SPECIFIC_PASSWORD` | An app-specific password, made like above |
| `APPLE_TEAM_ID` | Your team ID |

3. Put `homou.p12` and its password into your password manager, and delete the file from your Desktop. Whoever has both can sign programs in your name.
4. In `.github/workflows/release.yml`, take away the `#` in front of the line with `macos-latest`, and push that.
5. **Actions > Release > Run workflow** builds and opens the app on all three systems and publishes nothing. All green? Then steps 2 and 4 above are not needed any more.

## Who made it

None of these questions names you. But the signature does, and everybody can read it, for example with `spctl -a -vv /Applications/Homou.app`: "Developer ID Application", the name of your team and its ID. System Settings may show the name too, under **Login Items & Extensions**. It cannot be left out, and changing it later means that no app out there can update itself any more.

## How it is made

- `desktop/download.mjs` says what goes in. `scripts/release-mac.mjs` makes the Mac files. `.github/workflows/release.yml` builds the others, opens each once on its own system and makes the draft.
- On your own computer, without a certificate: `npm run app:build` puts it into `release`, unsigned. Then `node scripts/try-app.mjs` sees whether it opens.
- A Mac can also build the other two: `GITHUB_REPOSITORY=you/homou npm run app:build -- --win --x64`, or `--linux --x64`. Without your repository in it, an app never finds a new version.
- `CRM_APP_DIR` makes an app keep everything in another folder, and `CRM_PORT` changes its port. Use both when you try one out, so it stays away from your real data.
- A signed Mac app runs in a strict mode. The only two things it is allowed beyond that are in `desktop/entitlements.plist`: running the code of web pages quickly, and the microphone for calls and dictation.
- Claude Code is not inside, because it is Anthropic's to hand out. For the Claude sign-in the app uses the one on the computer.
