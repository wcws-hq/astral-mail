import { StyleSheet, View } from 'react-native';
import { space } from '@/theme/tokens';
import { Banner, Button } from '@/ui';
import { trackerSummary, pixelTotal, type ScanResult } from '../trackers';
import { RECEIPT_TEXT, REMOTE_TEXT, encryptedNotice, signedNotice, type BannerId, type BannerInput } from './banners';

interface ReaderBannersProps {
  plan: BannerId[];
  input: BannerInput;
  trackers: ScanResult;
  onSendReceipt: () => void;
  onSkipReceipt: () => void;
  onLoadRemote: () => void;
  onShowTrackers: () => void;
}

/** The notices above the message, in the order bannerPlan gave. */
export function ReaderBanners({
  plan,
  input,
  trackers,
  onSendReceipt,
  onSkipReceipt,
  onLoadRemote,
  onShowTrackers,
}: ReaderBannersProps) {
  if (plan.length === 0) return null;
  return (
    <View style={styles.list}>
      {plan.map((id) => {
        switch (id) {
          case 'receipt':
            return (
              <View key={id} style={styles.pair}>
                <Banner
                  testID="banner-receipt"
                  icon="mail-open"
                  text={RECEIPT_TEXT}
                  actionLabel="Send receipt"
                  onAction={onSendReceipt}
                />
                <Button label="Not now" variant="ghost" onPress={onSkipReceipt} style={styles.skip} />
              </View>
            );
          case 'remote':
            return (
              <Banner
                key={id}
                testID="banner-remote"
                icon="shield"
                text={REMOTE_TEXT}
                actionLabel="Load images"
                onAction={onLoadRemote}
              />
            );
          case 'trackers': {
            const onlyParameters = pixelTotal(trackers) === 0 && trackers.clicks.length === 0;
            const tail = onlyParameters ? ' (removed from the links)' : '';
            return (
              <Banner
                key={id}
                testID="banner-trackers"
                icon="eye-off"
                text={`${trackerSummary(trackers, input.allowRemote)}${tail}`}
                actionLabel="Details"
                onAction={onShowTrackers}
              />
            );
          }
          case 'signed': {
            const notice = input.signed ? signedNotice(input.signed) : null;
            return notice ? (
              <Banner
                key={id}
                testID="banner-signed"
                icon={notice.tone === 'warning' ? 'alert-triangle' : 'check-circle'}
                tone={notice.tone}
                text={notice.text}
              />
            ) : null;
          }
          case 'encrypted': {
            const notice = input.encrypted ? encryptedNotice(input.encrypted) : null;
            return notice ? (
              <Banner key={id} testID="banner-encrypted" icon="lock" tone={notice.tone} text={notice.text} />
            ) : null;
          }
        }
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: space[2] },
  pair: { gap: space[1] },
  skip: { alignSelf: 'flex-end' },
});
