import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Dialog, TextField } from '@/ui';

/**
 * Asks for the mailbox password again before something that needs it (adding a passkey, saving the sign-in behind Face ID).
 * The value only travels to the caller; the field is cleared when the dialog closes.
 */
export function usePasswordPrompt(): { ask: (reason: string) => Promise<string | null>; dialog: ReactNode } {
  const [visible, setVisible] = useState(false);
  const [reason, setReason] = useState('');
  const [value, setValue] = useState('');
  const resolver = useRef<((password: string | null) => void) | null>(null);

  const ask = useCallback(
    (why: string) =>
      new Promise<string | null>((resolve) => {
        resolver.current = resolve;
        setReason(why);
        setValue('');
        setVisible(true);
      }),
    [],
  );

  const close = (password: string | null): void => {
    setVisible(false);
    setValue('');
    resolver.current?.(password);
    resolver.current = null;
  };

  const dialog = (
    <Dialog
      visible={visible}
      title="Enter your password"
      message={reason}
      confirmLabel="Continue"
      confirmDisabled={value === ''}
      onConfirm={() => {
        close(value);
      }}
      onCancel={() => {
        close(null);
      }}
    >
      <TextField
        label="Mailbox password"
        value={value}
        onChangeText={setValue}
        secureTextEntry
        revealable
        autoCapitalize="none"
        autoCorrect={false}
        textContentType="password"
        autoFocus
        testID="password-prompt-input"
      />
    </Dialog>
  );
  return { ask, dialog };
}
