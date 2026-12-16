/**
 * The one API client of the running app: it needs the server address (chosen on first launch) and the session cookie
 * jar. Screens and queries reach it through getApi(); sign-out and a server change reset it.
 */
import * as SecureStore from 'expo-secure-store';
import { ApiClient, type ResumeOutcome } from './api-client';
import { noteNetworkResult } from './connectivity';
import { CookieJar } from './cookies';

const COOKIE_KEY = 'astral.session-cookie';

export const cookieJar = new CookieJar();

let csrf = '';
let api: ApiClient | null = null;
let sessionEnded: () => void = () => undefined;
let resumer: (() => Promise<ResumeOutcome>) | null = null;
let epoch = 0;

/** The store that owns "signed in" registers itself here, so a 401 anywhere returns to sign-in. */
export function onSessionEnded(handler: () => void): void {
  sessionEnded = handler;
}

/** The session store registers how a lost session is resumed (a phone that stays signed in). */
export function onSessionLost(handler: () => Promise<ResumeOutcome>): void {
  resumer = handler;
}

/** Saves the session cookie in the OS secure store (this device only, after first unlock). Not behind biometrics: the server expires the session by itself. */
async function persistCookies(): Promise<void> {
  const header = cookieJar.header();
  if (header === '') await SecureStore.deleteItemAsync(COOKIE_KEY);
  else
    await SecureStore.setItemAsync(COOKIE_KEY, header, {
      keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
    });
}

export async function restoreCookies(): Promise<void> {
  const saved = await SecureStore.getItemAsync(COOKIE_KEY);
  if (saved) cookieJar.load(saved);
}

export function configureRuntime(baseUrl: string): ApiClient {
  api = new ApiClient({
    baseUrl,
    cookies: cookieJar,
    csrfToken: () => csrf,
    authEpoch: () => epoch,
    resumeSession: () => (resumer ? resumer() : Promise.resolve('ended')),
    onSessionEnded: () => {
      csrf = '';
      cookieJar.clear();
      void persistCookies();
      sessionEnded();
    },
    onNetworkResult: noteNetworkResult,
    onCookiesChanged: () => {
      void persistCookies();
    },
  });
  return api;
}

export function getApi(): ApiClient {
  if (!api) throw new Error('The server address is not set yet.');
  return api;
}

export function hasApi(): boolean {
  return api !== null;
}

export function hasCsrfToken(): boolean {
  return csrf !== '';
}

export function setCsrfToken(token: string): void {
  if (token !== csrf) epoch += 1;
  csrf = token;
}

/** Forgets the session: the cookie jar, the token and the saved cookie. */
export async function clearSessionState(): Promise<void> {
  csrf = '';
  cookieJar.clear();
  await SecureStore.deleteItemAsync(COOKIE_KEY);
}

export function dropApi(): void {
  api = null;
}
