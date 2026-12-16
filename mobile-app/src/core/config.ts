import Constants from 'expo-constants';

/** The server address built into this app (EXPO_PUBLIC_SERVER_URL at build time), or '' when people enter their own. */
export function defaultServerUrl(): string {
  const extra = Constants.expoConfig?.extra as { defaultServerUrl?: unknown } | undefined;
  return typeof extra?.defaultServerUrl === 'string' ? extra.defaultServerUrl : '';
}
