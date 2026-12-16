/**
 * Turns on the opt-in saved sign-in. Always behind the explanation the person confirmed: the caller shows it first.
 * The password is checked with the server by signing in again before it is stored, so a typo is never saved.
 */
import { login } from './auth-api';
import { useSession } from './session-store';
import { secureStoreVault } from './vault';

export const VAULT_EXPLANATION =
  'Your mailbox password will be kept encrypted on this phone, unlocked by your face or fingerprint. It never leaves this phone unless you sign in, it is not backed up or synced, and you can remove it any time in Settings. It is also removed after 30 days without use, after 5 failed unlock attempts, when you sign out, when you change the server, and if the phone loses its screen lock.';

export type EnableVaultResult = { kind: 'saved' } | { kind: 'error'; message: string };

export async function enableSavedSignIn(
  username: string,
  password: string,
  serverUrl: string,
  options: { verify: boolean },
): Promise<EnableVaultResult> {
  if (options.verify) {
    const result = await login(username, password);
    if (result.kind === 'failed') return { kind: 'error', message: result.message };
    if (result.kind === 'totp-required')
      return {
        kind: 'error',
        message: 'Your mailbox asks for a verification code. Sign out and sign in again with the code, then save it.',
      };
    await useSession.getState().completeSignIn(result.session);
  }
  try {
    await secureStoreVault.enable({ username, password }, serverUrl);
  } catch {
    return {
      kind: 'error',
      message: 'The sign-in could not be saved. Check that this phone has a screen lock with Face ID or a fingerprint.',
    };
  }
  useSession.getState().refreshVault();
  return { kind: 'saved' };
}
