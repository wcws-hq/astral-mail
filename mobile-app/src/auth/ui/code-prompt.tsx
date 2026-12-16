import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Dialog, TextField } from '@/ui';

/**
 * Asks for the 6 digit code of the mailbox's authenticator app when the server needs it in the middle of a flow.
 * `ask()` resolves with the code, or null when the person cancels; render `dialog` once in the screen.
 */
export function useCodePrompt(): { ask: () => Promise<string | null>; dialog: ReactNode } {
  const [visible, setVisible] = useState(false);
  const [code, setCode] = useState('');
  const resolver = useRef<((value: string | null) => void) | null>(null);

  const ask = useCallback(
    () =>
      new Promise<string | null>((resolve) => {
        resolver.current = resolve;
        setCode('');
        setVisible(true);
      }),
    [],
  );

  const close = (value: string | null): void => {
    setVisible(false);
    resolver.current?.(value);
    resolver.current = null;
  };

  const dialog = (
    <Dialog
      visible={visible}
      title="Verification code"
      message="Your mailbox asks for the 6 digit code from your authenticator app."
      confirmLabel="Continue"
      confirmDisabled={code.length !== 6}
      onConfirm={() => {
        close(code);
      }}
      onCancel={() => {
        close(null);
      }}
    >
      <TextField
        label="Code"
        value={code}
        onChangeText={(text) => {
          setCode(text.replace(/\D/g, '').slice(0, 6));
        }}
        keyboardType="number-pad"
        textContentType="oneTimeCode"
        maxLength={6}
        autoFocus
        testID="code-prompt-input"
      />
    </Dialog>
  );
  return { ask, dialog };
}
