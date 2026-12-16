import fs from 'node:fs';
import path from 'node:path';
import { withDangerousMod, withEntitlementsPlist, type ConfigPlugin } from 'expo/config-plugins';
import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * Everything that differs between deployments comes from the environment, never from the repository:
 *   EXPO_PUBLIC_SERVER_URL   the Astral Mail server this build talks to by default (people can still enter another one).
 *                            When it is https, its host becomes the passkey associated domain (webcredentials:<host>).
 *   APP_ALLOW_CLEARTEXT      set to 1 to let an Android development build talk plain http to a server on this network (never for a release).
 *   APP_BUNDLE_ID            iOS bundle identifier and Android application id.
 *   APPLE_TEAM_ID            only needed to publish the apple-app-site-association file on the server (docs/mobile-app.md).
 *   APP_PUSH_MODE            "production" for a TestFlight or store build (APNs production); anything else is a development build (APNs sandbox).
 *   GOOGLE_SERVICES_FILE     path of the Firebase google-services.json for Android push. Without it the Android build has no push token and
 *                            the app still syncs whenever it is opened.
 */
const BUNDLE_ID = process.env.APP_BUNDLE_ID ?? 'com.example.astralmail';

function passkeyDomain(): string | undefined {
  const url = process.env.EXPO_PUBLIC_SERVER_URL;
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' ? parsed.hostname : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Builds for a phone (docs/mobile-app.md, "Build and install on an iPhone"):
 * - The Run action of the generated Xcode scheme uses the Release configuration. A Debug build looks for the Metro
 *   bundler on the developer's Mac and shows "No script URL provided" without it; a Release build carries its JavaScript.
 * - APP_FREE_TEAM=1 (a free Apple developer team) removes the Push Notifications and Associated Domains entitlements,
 *   which a free team cannot sign. Passkeys and push do not work in such a build.
 */
const FREE_TEAM = process.env.APP_FREE_TEAM === '1';

const withDeviceBuildDefaults: ConfigPlugin = (config) => {
  const withEntitlements = withEntitlementsPlist(config, (mod) => {
    if (FREE_TEAM) {
      delete mod.modResults['aps-environment'];
      delete mod.modResults['com.apple.developer.associated-domains'];
    }
    return mod;
  });
  return withDangerousMod(withEntitlements, [
    'ios',
    (mod) => {
      const name = mod.modRequest.projectName ?? 'AstralMail';
      const scheme = path.join(
        mod.modRequest.platformProjectRoot,
        `${name}.xcodeproj`,
        'xcshareddata',
        'xcschemes',
        `${name}.xcscheme`,
      );
      if (fs.existsSync(scheme)) {
        const text = fs.readFileSync(scheme, 'utf8');
        fs.writeFileSync(scheme, text.replace(/(<LaunchAction[^>]*?buildConfiguration = ")Debug(")/s, '$1Release$2'));
      }
      return mod;
    },
  ]);
};

export default ({ config }: ConfigContext): ExpoConfig => {
  const domain = passkeyDomain();
  const googleServicesFile = process.env.GOOGLE_SERVICES_FILE;
  return withDeviceBuildDefaults({
    ...config,
    name: 'Astral Mail',
    slug: 'astral-mail',
    version: '0.1.0',
    orientation: 'portrait',
    scheme: 'astralmail',
    icon: './assets/icon.png',
    userInterfaceStyle: 'automatic',
    ios: {
      bundleIdentifier: BUNDLE_ID,
      supportsTablet: true,
      infoPlist: {
        NSFaceIDUsageDescription: 'Astral Mail uses Face ID to unlock the app and your saved sign-in.',
        NSCameraUsageDescription: 'Astral Mail uses the camera to attach photos to a message.',
        NSPhotoLibraryUsageDescription: 'Astral Mail lets you attach photos from your library to a message.',
        ITSAppUsesNonExemptEncryption: false,
        // Plain http is accepted only for a server on this device or network during development.
        NSAppTransportSecurity: { NSAllowsLocalNetworking: true },
      },
      ...(domain && !FREE_TEAM ? { associatedDomains: [`webcredentials:${domain}`] } : {}),
      ...(process.env.APPLE_TEAM_ID ? { appleTeamId: process.env.APPLE_TEAM_ID } : {}),
    },
    android: {
      package: BUNDLE_ID,
      adaptiveIcon: { foregroundImage: './assets/android-foreground.png', backgroundColor: '#7ba3f5' },
      predictiveBackGestureEnabled: true,
      permissions: ['USE_BIOMETRIC', 'CAMERA'],
      blockedPermissions: ['RECORD_AUDIO', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE'],
      ...(googleServicesFile ? { googleServicesFile } : {}),
    },
    plugins: [
      'expo-router',
      [
        'expo-splash-screen',
        {
          image: './assets/splash-icon.png',
          imageWidth: 96,
          backgroundColor: '#fafafa',
          dark: { image: './assets/splash-icon-dark.png', backgroundColor: '#0f0f10' },
        },
      ],
      'expo-secure-store',
      'expo-sqlite',
      [
        'expo-local-authentication',
        { faceIDPermission: 'Astral Mail uses Face ID to unlock the app and your saved sign-in.' },
      ],
      [
        'expo-image-picker',
        {
          photosPermission: 'Astral Mail lets you attach photos from your library to a message.',
          cameraPermission: 'Astral Mail uses the camera to attach photos to a message.',
          microphonePermission: false,
        },
      ],
      ['expo-build-properties', { android: { usesCleartextTraffic: process.env.APP_ALLOW_CLEARTEXT === '1' } }],
      [
        'expo-calendar',
        {
          calendarPermission:
            'Astral Mail adds your Astral Mail calendars to the Calendar app and copies changes you make there back to your mailbox. This only happens after you turn on calendar sync in Settings.',
          remindersPermission: false,
        },
      ],
      [
        'expo-contacts',
        {
          contactsPermission:
            'Astral Mail adds your Astral Mail contacts to the Contacts app and copies changes you make to them back to your mailbox. This only happens after you turn on contacts sync in Settings.',
        },
      ],
      [
        'expo-notifications',
        {
          mode: process.env.APP_PUSH_MODE === 'production' ? 'production' : 'development',
          enableBackgroundRemoteNotifications: true,
        },
      ],
      'expo-background-task',
      'expo-task-manager',
      '@react-native-community/datetimepicker',
    ],
    extra: { defaultServerUrl: process.env.EXPO_PUBLIC_SERVER_URL ?? '' },
  });
};
