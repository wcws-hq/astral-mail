/**
 * Whether passkeys can work on this phone with this server, and if not, why in plain words. The app can know these things
 * on its own, before anyone taps a button that would fail:
 *   - the phone: signing in with a passkey needs the WebAuthn PRF extension, which iOS has from 18 on;
 *   - the server address: a passkey is tied to a domain name, so it needs https and a host name, not an IP address;
 *   - on iOS, the build: it must carry the associated domain `webcredentials:<server host>` (app.config.ts adds it when the
 *     build was made with EXPO_PUBLIC_SERVER_URL, and it needs a paid Apple Developer Program team to sign).
 * What it cannot know: whether the server has passkeys on, whether apple-app-site-association is published, and whether the
 * person has a passkey; those show up as the server's answer, or as the error the platform gives (see passkey.ts).
 */
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { isLocalHost } from '@/core/server-url';
import { nativePasskeys } from './passkey';

export interface PasskeyAvailability {
  usable: boolean;
  /** Why not, in a sentence or two a person can act on; empty when usable. */
  reason: string;
}

export interface AvailabilityInput {
  platform: string;
  /** `Platform.Version`: the iOS version as text ("18.2") or the Android API level. */
  osVersion: string | number;
  /** The platform's own answer (Passkey.isSupported). */
  supported: boolean;
  serverUrl: string | null;
  /** The associated domains this build was made with, or undefined when it has none. */
  associatedDomains: readonly string[] | undefined;
}

/** First iOS release with the WebAuthn PRF extension, which is what unlocks the password. */
export const IOS_PRF_MAJOR = 18;

const USABLE: PasskeyAvailability = { usable: true, reason: '' };
const no = (reason: string): PasskeyAvailability => ({ usable: false, reason });

export function checkPasskeyAvailability(input: AvailabilityInput): PasskeyAvailability {
  const { platform, osVersion, supported, serverUrl, associatedDomains } = input;
  if (!supported) {
    return no(
      platform === 'ios'
        ? 'Passkeys are not available on this phone. They need iOS 15 or later, and iOS 18 to sign in to Astral Mail.'
        : 'Passkeys are not available on this phone. They need Android 9 or later.',
    );
  }
  if (platform === 'ios') {
    const major = Number.parseInt(String(osVersion), 10);
    if (Number.isFinite(major) && major < IOS_PRF_MAJOR) {
      return no(
        `Signing in with a passkey needs iOS ${IOS_PRF_MAJOR} or later. This iPhone has iOS ${major}. Use your password.`,
      );
    }
  }
  if (serverUrl === null) return USABLE;
  let host: string;
  let secure: boolean;
  try {
    const parsed = new URL(serverUrl);
    host = parsed.hostname;
    secure = parsed.protocol === 'https:';
  } catch {
    return USABLE;
  }
  if (!secure || isLocalHost(host) || /^[\d.]+$/.test(host) || host.startsWith('[')) {
    return no(
      `Passkeys need a server with a domain name and https, such as mail.example.com. This server is ${host}. Use your password.`,
    );
  }
  if (platform === 'ios' && !(associatedDomains ?? []).includes(`webcredentials:${host}`)) {
    return no(
      `This copy of Astral Mail was not built for passkeys on ${host}, so iOS will not allow them. It needs the associated domain webcredentials:${host}, which needs a paid Apple Developer Program team. Use your password.`,
    );
  }
  return USABLE;
}

/** The answer for the server this app is connected to. */
export function passkeyAvailability(serverUrl: string | null): PasskeyAvailability {
  const ios = Constants.expoConfig?.ios;
  return checkPasskeyAvailability({
    platform: Platform.OS,
    osVersion: Platform.Version,
    supported: nativePasskeys.isSupported(),
    serverUrl,
    associatedDomains: ios?.associatedDomains,
  });
}
