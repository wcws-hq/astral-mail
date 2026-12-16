/** The words of the Exchange card: what is created, the two iOS confirmations, and how to take it away again. */

/** What the profile is called on the phone, in Settings, General, VPN and Device Management. */
export const PROFILE_NAME = 'Astral Mail calendar and contacts';

export const EXCHANGE_COPY = {
  title: 'Sync with the Calendar and Contacts apps',
  intro:
    'Gives this iPhone a real Exchange account for calendar and contacts only. Mail stays off. Your Calendar and Contacts apps then sync on their own, and updates arrive by push when the mail server has it. iOS asks you to confirm twice.',
  consent:
    'Setting this up creates a dedicated app password in your mailbox that is limited to Exchange. It is shown nowhere and is held only inside the profile that iOS installs. You can remove it at any time here.',
  host: (host: string): string => `The account uses the Exchange address ${host}.`,
  setUp: 'Set up',
  stepsTitle: 'Before you start',
  steps: [
    '1. Safari asks to allow a configuration profile: tap Allow.',
    '2. Open Settings, tap Profile Downloaded near the top, then Install, and enter your passcode. The profile says Not Signed: that is expected, it is not signed by an authority.',
  ],
  mailOff: 'Mail is already switched off for this account. If you see a Mail switch, leave it off.',
  waitingTitle: 'Waiting for you to finish in Settings',
  waiting:
    'Safari should have opened with the profile. Tap Allow, then open Settings, tap Profile Downloaded, then Install. When you have finished, tap Done. Astral Mail cannot see what iOS does with the profile. If something went wrong, choose Remove, then set up again.',
  doneTitle: 'Set up on this iPhone',
  done: 'Your calendars and address books should now appear in the Calendar and Contacts apps. Astral Mail cannot check that the profile was installed. If nothing shows up after a few minutes, choose Remove, then set up again.',
  removeTitle: 'Remove sync with the Calendar and Contacts apps?',
  remove: [
    'The app password is revoked on the server now, so the account stops working even before the profile is removed.',
    `Then remove the profile from this iPhone: Settings, General, VPN and Device Management, ${PROFILE_NAME}, Remove Profile. If your version of iOS names these differently, use the equivalent place. The calendars and contacts of the account leave the phone with it.`,
    'Your mailbox is not changed.',
  ],
  revokeTitle: 'Revoke this sync password?',
  revoke: [
    'The Exchange account that uses it stops working. If it is on a phone, also remove the profile there: Settings, General, VPN and Device Management, then the profile, then Remove Profile.',
  ],
  othersTitle: 'Other sync passwords',
  othersTitleAlone: 'Sync passwords of this mailbox',
  others:
    'Made by Astral Mail for a profile installed earlier or on another phone. Revoking one stops the account that uses it.',
  limit: (max: number): string =>
    `This mailbox already has ${String(max)} phone sync passwords, which is the most it may have. Revoke one below to set up again.`,
  loading: 'Asking the server what is set up.',
  retry: 'Try again',
  openFailed: 'Safari could not be opened, so nothing was set up. The new password was revoked again. Try again.',
  revoked: 'Sync password revoked.',
  removed: 'Sync with the Calendar and Contacts apps removed. Remove the profile in Settings too.',
  duplicate:
    'The Exchange account and the copy into the apps below both put your events and contacts on this phone, so they can appear twice. Use one of them.',
  duplicateDismiss: 'Got it',
  noLocalSource:
    'This phone has no On My iPhone account, so Astral Mail cannot copy into it. Use Sync with the Calendar and Contacts apps above.',
  copyTitle: 'Copy without an account (advanced)',
  copyIntro:
    'Copies your calendars and contacts into the apps and back, from inside Astral Mail. This needs an On My iPhone account for calendars and contacts, and copies only while the app runs or wakes up.',
  android:
    'Astral Mail does not add accounts on Android. To sync the Calendar and Contacts apps, add the account yourself: in Android Settings go to Passwords and accounts, Add account, Exchange, with an app password that has Exchange access from your mail server. Or use a CalDAV and CardDAV app such as DAVx5. The addresses to enter are on the Native accounts screen below.',
} as const;
