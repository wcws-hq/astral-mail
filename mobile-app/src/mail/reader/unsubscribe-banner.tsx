import { StyleSheet, View } from 'react-native';
import { space } from '@/theme/tokens';
import { Banner, Dialog, ListRow, Sheet } from '@/ui';
import { chooseMessage, stepCopy } from './unsubscribe-flow';
import type { Unsubscribe } from './use-unsubscribe';

interface UnsubscribeBannerProps {
  unsubscribe: Unsubscribe;
  senderName: string;
}

/** A quiet banner for mailings, and the confirmations of the way chosen. */
export function UnsubscribeBanner({ unsubscribe, senderName }: UnsubscribeBannerProps) {
  const { banner, step, offer, busy } = unsubscribe;
  return (
    <>
      {banner?.kind === 'offer' ? (
        <View style={styles.wrap}>
          <Banner
            testID="banner-unsubscribe"
            icon="bell-off"
            text={`Stop getting mail from ${senderName}? ${banner.note}`}
            actionLabel={busy ? 'Working' : 'Unsubscribe'}
            onAction={() => {
              if (!busy) void unsubscribe.start();
            }}
          />
        </View>
      ) : null}
      {banner?.kind === 'remembered' ? (
        <View style={styles.wrap}>
          <Banner testID="banner-unsubscribed" icon="check-circle" text={banner.text} />
        </View>
      ) : null}
      {offer && step && step !== 'choose' ? (
        <Dialog
          visible
          {...stepCopy(step, offer, senderName)}
          onConfirm={() => void unsubscribe.confirm()}
          onCancel={unsubscribe.cancel}
          testID="unsubscribe-dialog"
        />
      ) : null}
      {offer && step === 'choose' ? (
        <Sheet visible onClose={unsubscribe.cancel} title="Unsubscribe" testID="unsubscribe-choose">
          <View style={styles.choose}>
            <ListRow
              title="Write the email"
              subtitle={`Opens a message to ${(offer.mailto?.to ?? []).join(', ')} that you send yourself.`}
              icon="mail"
              onPress={() => void unsubscribe.confirm('email')}
            />
            <ListRow
              title="Open the page"
              subtitle={chooseMessage(offer.web?.host ?? 'The sender')}
              icon="globe"
              onPress={() => void unsubscribe.confirm('web')}
            />
          </View>
        </Sheet>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create({
  wrap: { marginBottom: space[2] },
  choose: { paddingBottom: space[2] },
});
