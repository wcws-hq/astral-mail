import { Image } from 'expo-image';
import * as WebBrowser from 'expo-web-browser';
import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { getApi } from '@/core/runtime';
import { useTheme } from '@/theme/provider';
import { radius, space } from '@/theme/tokens';
import { Button, Chip, Dialog, Icon, Skeleton, Text, toastError } from '@/ui';
import { languageTag } from '../format';
import { CalendarBody, OrderBody, ParcelBody } from './card-body';
import { readerTimeZone } from './card-format';
import type { CardItem } from './card-invitations';
import { CARD_ICONS, cardState, type CardEnvironment } from './card-views';
import { hostOf, isTrustedHost, safeUrl, type Card, type CardAction } from './cards-model';

/** Cards shown before "Show more". */
export const COLLAPSED_CARDS = 2;

/** Meeting links and the sender's own site open at once; any other address asks first. */
export function needsConfirmation(action: CardAction, card: Card): boolean {
  const url = safeUrl(action.url);
  if (url === null) return false;
  return !action.sameDomain && !isTrustedHost(hostOf(url), card.sender.domain);
}

interface EmailCardsProps {
  items: CardItem[];
  /** The page is still waiting for cards it has reason to expect (an invitation, structured data). */
  expecting: boolean;
  loading: boolean;
  /** Card pictures come from the sender's server through ours; they load only when remote images are allowed. */
  imagesAllowed: boolean;
  ownEmail: string;
  busy: boolean;
  /** SOGo language and time zone of the mailbox. */
  language: string | undefined;
  timeZone: string | undefined;
  onImip: (item: CardItem, action: string) => void;
}

function CardPicture({ card }: { card: Card }) {
  const { palette } = useTheme();
  const [failed, setFailed] = useState(false);
  if (card.image === null || failed) {
    return (
      <View style={[styles.tile, { backgroundColor: palette.accentSoft }]}>
        <Icon name={CARD_ICONS[card.type] ?? 'info'} size={20} color={palette.accent} />
      </View>
    );
  }
  const api = getApi();
  return (
    <Image
      source={{ uri: api.url(card.image), headers: api.authHeaders() }}
      style={styles.tile}
      contentFit="cover"
      accessibilityElementsHidden
      onError={() => {
        setFailed(true);
      }}
    />
  );
}

/** The cards above the message: calendar invitations, orders and parcels read from the email. Nothing is shown when there are none. */
export function EmailCards({
  items,
  expecting,
  loading,
  imagesAllowed,
  ownEmail,
  busy,
  language,
  timeZone,
  onImip,
}: EmailCardsProps) {
  const { palette } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState<{ action: CardAction; card: Card } | null>(null);
  const [removing, setRemoving] = useState<CardItem | null>(null);
  const [now] = useState(() => new Date());
  const env = useMemo<CardEnvironment>(
    () => ({ locale: languageTag(language), timeZone: readerTimeZone(timeZone), now, ownEmail }),
    [language, timeZone, now, ownEmail],
  );

  const open = (action: CardAction, card: Card): void => {
    const url = safeUrl(action.url);
    if (url === null) return;
    if (needsConfirmation(action, card)) {
      setPending({ action, card });
      return;
    }
    WebBrowser.openBrowserAsync(url).catch(() => {
      toastError('The link could not be opened.');
    });
  };

  if (items.length === 0) {
    if (!(loading && expecting)) return null;
    return (
      <View
        style={[styles.card, { backgroundColor: palette.surface, borderColor: palette.border }]}
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel="Reading the email summary"
        testID="cards-skeleton"
      >
        <View style={styles.head}>
          <Skeleton width={40} height={40} radius={radius.control} />
          <View style={styles.titles}>
            <Skeleton width="60%" />
            <Skeleton width="40%" height={12} />
          </View>
        </View>
        <Skeleton width="80%" />
      </View>
    );
  }

  const shown = expanded ? items : items.slice(0, COLLAPSED_CARDS);
  const more = items.length - COLLAPSED_CARDS;
  return (
    <View style={styles.list} testID="cards" accessibilityLabel="Email summary">
      {shown.map((item) => {
        const { card, invitation } = item;
        const state = cardState(card, env);
        return (
          <View
            key={card.id}
            style={[
              styles.card,
              {
                backgroundColor: palette.surface,
                borderColor: palette.border,
                opacity: state.cancelled || state.past ? 0.85 : 1,
              },
            ]}
            testID={`card-${card.type}`}
          >
            <View style={styles.head}>
              <CardPicture card={{ ...card, image: imagesAllowed ? card.image : null }} />
              <View style={styles.titles}>
                <Text variant="bodyMedium" accessibilityRole="header" selectable>
                  {card.title}
                </Text>
                {card.subtitle ? (
                  <Text variant="caption" color="muted" selectable>
                    {card.subtitle}
                  </Text>
                ) : null}
              </View>
            </View>
            {state.badges.length > 0 ? (
              <View style={styles.badges}>
                {state.badges.map((badge) => (
                  <Chip
                    key={badge.text}
                    label={badge.text}
                    compact
                    textColor={badge.tone === 'bad' ? palette.danger : palette.text2}
                  />
                ))}
              </View>
            ) : null}
            {card.type === 'calendar' ? (
              <CalendarBody
                card={card}
                invitation={invitation}
                env={env}
                busy={busy}
                onOpenLink={(action) => {
                  open(action, card);
                }}
                onAnswer={(action) => {
                  onImip(item, action);
                }}
                onLink={(action) => {
                  if (action === 'deleteFromCalendar') setRemoving(item);
                  else onImip(item, action);
                }}
              />
            ) : null}
            {card.type === 'order' ? (
              <OrderBody
                card={card}
                env={env}
                onOpenLink={(action) => {
                  open(action, card);
                }}
              />
            ) : null}
            {card.type === 'parcel' ? (
              <ParcelBody
                card={card}
                env={env}
                onOpenLink={(action) => {
                  open(action, card);
                }}
              />
            ) : null}
          </View>
        );
      })}
      {more > 0 ? (
        <Button
          label={expanded ? 'Show fewer' : `Show ${more} more`}
          variant="ghost"
          onPress={() => {
            setExpanded((value) => !value);
          }}
          accessibilityHint={expanded ? 'Hides some cards' : 'Shows the other cards'}
        />
      ) : null}
      {items.some((item) => !item.fallback) ? (
        <Text variant="caption" color="muted">
          Based on this email
        </Text>
      ) : null}
      {pending ? (
        <Dialog
          visible
          title="Open this link?"
          message={`This opens ${hostOf(safeUrl(pending.action.url) ?? '')} in the browser. The sender and that site may see your visit.`}
          confirmLabel="Open"
          onConfirm={() => {
            const url = safeUrl(pending.action.url);
            setPending(null);
            if (url !== null)
              WebBrowser.openBrowserAsync(url).catch(() => {
                toastError('The link could not be opened.');
              });
          }}
          onCancel={() => {
            setPending(null);
          }}
        />
      ) : null}
      {removing ? (
        <Dialog
          visible
          title="Remove from calendar?"
          message="The cancelled event will be removed from your calendar."
          confirmLabel="Remove"
          confirmVariant="danger"
          onConfirm={() => {
            const item = removing;
            setRemoving(null);
            onImip(item, 'deleteFromCalendar');
          }}
          onCancel={() => {
            setRemoving(null);
          }}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: space[3] },
  card: { borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.card, padding: space[4], gap: space[3] },
  head: { flexDirection: 'row', alignItems: 'center', gap: space[3] },
  titles: { flex: 1, gap: 2 },
  tile: { width: 40, height: 40, borderRadius: radius.control, alignItems: 'center', justifyContent: 'center' },
  badges: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
});
