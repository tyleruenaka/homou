/**
 * What goes into the app people download, for electron-builder: `npm run app:build`. Everything is inside: the window, the server as it is in
 * this folder, the screens and the database. Read docs/RELEASE.md before a release.
 */
const { CSC_LINK, APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID, APPLE_KEYCHAIN_PROFILE, GITHUB_REPOSITORY } = process.env, [owner, repo] = GITHUB_REPOSITORY?.split('/') ?? []
// On your own Mac (scripts/release-mac.mjs) the certificate and the sign-in for Apple's check stay in the keychain. GitHub gets them as secrets.
const signed = !!CSC_LINK || !!APPLE_KEYCHAIN_PROFILE, apple = APPLE_KEYCHAIN_PROFILE ? { keychainProfile: APPLE_KEYCHAIN_PROFILE } : { appleId: APPLE_ID, appleIdPassword: APPLE_APP_SPECIFIC_PASSWORD, teamId: APPLE_TEAM_ID }
// GitHub hands over an empty one where there is no secret, and that is not a certificate.
if (!CSC_LINK) delete process.env.CSC_LINK
// Signed and not looked at by Apple is worth nothing: a Mac refuses to open it.
if (signed && !Object.values(apple).every(Boolean)) throw new Error('The certificate is there, but APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD or APPLE_TEAM_ID is missing. See docs/RELEASE.md.')
export default {
  appId: 'io.homou.app',
  productName: 'Homou',
  directories: { output: 'release', buildResources: 'desktop' },
  extraMetadata: { main: 'desktop/main.ts', signed, desktopName: 'homou.desktop' },
  // Nothing else from this folder, and never "data".
  files: [
    'desktop/**', '!desktop/{build.ts,download.mjs,entitlements.plist}', 'server/**', 'shared/**', 'cloud/**', 'dist/**', 'package.json',
    // What goes online with "Host it on Cloudflare", ready-made by scripts/build-cloudflare.mjs.
    'host/cloudflare/out/**',
    // The database comes ready-made for every system, and each app gets the one it needs. `${platform}` would be the system it is built on.
    '!node_modules/better-sqlite3/{deps,src,binding.gyp}', '!node_modules/better-sqlite3/prebuilds/*', 'node_modules/better-sqlite3/prebuilds/${env.CRM_SYSTEM}-${arch}.node',
    // What goes online with "Host it on Vercel" is this same program, on Linux (server/host/program.ts).
    'host/vercel/**', 'node_modules/better-sqlite3/prebuilds/linux-x64.node',
    // Claude Code is not ours to hand out. The app uses the one on the computer (server/ai/claude-code.ts).
    '!node_modules/@anthropic-ai/claude-agent-sdk-*/**',
  ],
  // Whose work is inside, and on what terms. The licences of Electron and Chromium come along by themselves.
  extraResources: ['LICENSE', 'THIRD-PARTY-NOTICES.txt'],
  beforePack: ({ electronPlatformName }) => { process.env.CRM_SYSTEM = electronPlatformName },
  npmRebuild: false,
  // A certificate of the wrong kind stops the build instead of being left out.
  forceCodeSigning: signed,
  electronFuses: { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, onlyLoadAppFromAsar: true, enableEmbeddedAsarIntegrityValidation: true },
  artifactName: '${productName}-${os}-${arch}.${ext}',
  publish: repo ? { provider: 'github', owner, repo } : null,
  mac: {
    target: ['dmg', 'zip'], category: 'public.app-category.business', darkModeSupport: true,
    identity: signed ? undefined : '-', hardenedRuntime: signed, entitlements: 'desktop/entitlements.plist', entitlementsInherit: 'desktop/entitlements.plist',
    extendInfo: {
      NSMicrophoneUsageDescription: 'So the people you call can hear you, and what you dictate is written down.',
      NSDownloadsFolderUsageDescription: 'To save files there, and to bring in lists of people when you turn that on.',
      // Claude Code runs under the name of the app, and looks at skills of yours that lie there.
      NSDocumentsFolderUsageDescription: 'To take along the data of a CRM you kept there. With your Claude sign-in, Claude Code may look there too. You can say no.',
      NSDesktopFolderUsageDescription: 'To take along the data of a CRM you kept there. With your Claude sign-in, Claude Code may look there too. You can say no.',
    },
  },
  // Apple looks at the disk image too, and it carries the answer along, so a Mac without internet believes it as well. That changes the file after its
  // checksum would have been written down, and an update never takes the disk image, only the zip.
  dmg: { title: '${productName} ${version}', sign: signed, writeUpdateInfo: false },
  artifactBuildCompleted: async ({ file }) => { if (signed && file.endsWith('.dmg')) await (await import('@electron/notarize')).notarize({ appPath: file, ...apple }) },
  // Only a Mac wants room around its icon (logo/make.mjs).
  win: { target: 'nsis', icon: 'desktop/icon-full.png' },
  linux: { target: 'AppImage', icon: 'desktop/icon-full.png', category: 'Office', syncDesktopName: true },
  toolsets: { appimage: '1.0.3' },
}
