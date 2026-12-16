import Constants from 'expo-constants';
import { useState } from 'react';
import { useSession } from '@/auth/session-store';
import { describeError } from '@/core/errors';
import { Dialog, ListRow, toastError } from '@/ui';
import { serverHost } from './settings-model';
import { SettingsGroup } from './settings-ui';

/** The version, the server and the way to change it. Changing the server signs out and clears this phone. */
export function AboutGroup({ fullAddress = false }: { fullAddress?: boolean }) {
  const serverUrl = useSession((state) => state.serverUrl);
  const changeServer = useSession((state) => state.changeServer);
  const [asking, setAsking] = useState(false);
  const [working, setWorking] = useState(false);
  const version = Constants.expoConfig?.version;

  const confirm = async (): Promise<void> => {
    setWorking(true);
    try {
      await changeServer();
    } catch (error) {
      toastError(describeError(error));
    } finally {
      setWorking(false);
      setAsking(false);
    }
  };

  return (
    <>
      <SettingsGroup title="About">
        <ListRow icon="info" title="Astral Mail" subtitle={version ? `Version ${version}` : 'Version unknown'} />
        <ListRow
          icon="monitor"
          title="Mail server"
          subtitle={(fullAddress ? serverUrl : serverHost(serverUrl)) || 'Not set'}
        />
        <ListRow
          title="Change server"
          subtitle="Use Astral Mail with a different server."
          icon="globe"
          onPress={() => {
            setAsking(true);
          }}
        />
      </SettingsGroup>
      <Dialog
        visible={asking}
        title="Change server?"
        message="This signs you out and clears saved mail and any saved sign-in from this phone. You then enter the address of the new server."
        confirmLabel="Change server"
        confirmVariant="danger"
        confirmLoading={working}
        onConfirm={() => {
          void confirm();
        }}
        onCancel={() => {
          setAsking(false);
        }}
        testID="change-server-dialog"
      />
    </>
  );
}
