import { StyleSheet, View } from 'react-native';
import { useTheme } from '@/theme/provider';
import { space } from '@/theme/tokens';
import { Button, Chip, Icon, Text, type IconName } from '@/ui';
import type { Invitation } from '../parts';
import type { Card, CardAction } from './cards-model';
import {
  calendarView,
  orderView,
  parcelView,
  type CardEnvironment,
  type ImipLink,
  type RsvpAction,
} from './card-views';

interface BodyProps {
  card: Card;
  env: CardEnvironment;
  onOpenLink: (action: CardAction) => void;
}

function Line({ icon, children }: { icon: IconName; children: string }) {
  const { palette } = useTheme();
  return (
    <View style={styles.line}>
      <Icon name={icon} size={16} color={palette.muted} />
      <Text variant="body" color="text2" style={styles.lineText} selectable>
        {children}
      </Text>
    </View>
  );
}

function Facts({ facts }: { facts: { label: string; value: string }[] }) {
  if (facts.length === 0) return null;
  return (
    <View style={styles.facts}>
      {facts.map((fact, index) => (
        <View key={`${fact.label}-${index}`} style={styles.fact}>
          <Text variant="caption" color="muted" style={styles.factLabel}>
            {fact.label}
          </Text>
          <Text variant="body" style={styles.factValue} selectable>
            {fact.value}
          </Text>
        </View>
      ))}
    </View>
  );
}

interface CalendarBodyProps extends BodyProps {
  invitation: Invitation | null;
  busy: boolean;
  onAnswer: (action: RsvpAction) => void;
  onLink: (action: ImipLink) => void;
}

/** An event: when, where, who is coming, and the answers SOGo offers (accept, tentative, decline). */
export function CalendarBody({ card, invitation, env, busy, onAnswer, onLink, onOpenLink }: CalendarBodyProps) {
  const { palette } = useTheme();
  const view = calendarView(card, invitation, env);
  const locked = busy || view.past;
  return (
    <View style={styles.body}>
      {view.when ? <Line icon="clock">{view.hint ? `${view.hint}, ${view.when}` : view.when}</Line> : null}
      {view.recurrence ? <Line icon="repeat">{view.recurrence}</Line> : null}
      {view.location ? <Line icon="map-pin">{view.location}</Line> : null}
      {view.organizer ? <Line icon="user">{view.organizer}</Line> : null}
      <Facts facts={view.fields} />
      {view.join ? (
        <Button
          label={view.join.label}
          variant={view.past ? 'secondary' : 'primary'}
          icon="external-link"
          onPress={() => {
            if (view.join) onOpenLink(view.join.action);
          }}
        />
      ) : null}
      {view.reply ? <Line icon={view.reply.icon}>{view.reply.text}</Line> : null}
      {view.guests.length > 0 ? (
        <View style={styles.guests}>
          <Text variant="label" color="text2" accessibilityRole="header">
            Guests
          </Text>
          {view.guests.map((guest, index) => (
            <View
              key={`${guest.name}-${index}`}
              style={styles.guest}
              accessible
              accessibilityLabel={`${guest.name}${guest.self ? ', you' : ''}, ${guest.statusText}`}
            >
              <Text variant="body" style={styles.guestName} numberOfLines={1}>
                {guest.self ? `${guest.name} (you)` : guest.name}
              </Text>
              <View style={styles.status}>
                <Icon name={guest.icon} size={14} color={palette.muted} />
                <Text variant="caption" color="text2">
                  {guest.statusText}
                </Text>
              </View>
            </View>
          ))}
          {view.moreGuests > 0 ? (
            <Text variant="caption" color="muted">
              and {view.moreGuests} more
            </Text>
          ) : null}
        </View>
      ) : null}
      {view.description ? (
        <Text variant="body" color="text2" numberOfLines={6} selectable>
          {view.description}
        </Text>
      ) : null}
      {view.revision !== null ? <Line icon="edit">{`Revision ${view.revision}`}</Line> : null}
      {view.cancelled ? <Line icon="info">This event was cancelled</Line> : null}
      {view.rsvp.length > 0 ? (
        <View
          style={[styles.answers, { opacity: locked && !busy ? 0.6 : 1 }]}
          accessibilityRole="radiogroup"
          accessibilityLabel="Your response"
          testID="rsvp"
        >
          {view.rsvp.map((entry) => (
            <Chip
              key={entry.action}
              label={entry.label}
              selected={entry.chosen}
              {...(entry.chosen ? { icon: 'check' as const } : {})}
              onPress={() => {
                if (!locked && !entry.chosen) onAnswer(entry.action);
              }}
              testID={`rsvp-${entry.action}`}
            />
          ))}
        </View>
      ) : null}
      {view.links.length > 0 ? (
        <View style={styles.links}>
          {view.links.map((entry) => (
            <Button
              key={entry.action}
              label={entry.label}
              variant="secondary"
              disabled={busy}
              onPress={() => {
                onLink(entry.action);
              }}
              testID={`imip-${entry.action}`}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** A purchase: the items, the total and a link to the order. */
export function OrderBody({ card, env, onOpenLink }: BodyProps) {
  const view = orderView(card, env);
  return (
    <View style={styles.body}>
      {view.items.map((item, index) => (
        <View key={`${item.name}-${index}`} style={styles.item}>
          <Text variant="body" style={styles.itemName} numberOfLines={2}>
            {item.quantity && item.quantity > 1 ? `${item.name} x${item.quantity}` : item.name}
          </Text>
          {item.price ? <Text variant="body">{item.price}</Text> : null}
        </View>
      ))}
      {view.more > 0 ? (
        <Text variant="caption" color="muted">{`+${view.more} more ${view.more === 1 ? 'item' : 'items'}`}</Text>
      ) : null}
      {view.total ? (
        <View style={styles.item}>
          <Text variant="bodyMedium">Total</Text>
          <Text variant="bodyMedium">{view.total}</Text>
        </View>
      ) : null}
      {view.meta ? (
        <Text variant="caption" color="muted">
          {view.meta}
        </Text>
      ) : null}
      {view.open ? <LinkButton action={view.open} primary onOpenLink={onOpenLink} /> : null}
    </View>
  );
}

/** A shipment: when it is expected, the facts the sender printed and the track button. */
export function ParcelBody({ card, env, onOpenLink }: BodyProps) {
  const view = parcelView(card, env);
  return (
    <View style={styles.body}>
      {view.expected ? (
        <View style={styles.item}>
          <Text variant="bodyMedium">Expected</Text>
          <Text variant="bodyMedium">{view.expected}</Text>
        </View>
      ) : null}
      {view.hint ? (
        <Text variant="caption" color="muted">
          {view.hint}
        </Text>
      ) : null}
      <Facts facts={view.facts} />
      {view.track ? <LinkButton action={view.track} primary onOpenLink={onOpenLink} /> : null}
    </View>
  );
}

function LinkButton({
  action,
  primary,
  onOpenLink,
}: {
  action: CardAction;
  primary: boolean;
  onOpenLink: (action: CardAction) => void;
}) {
  return (
    <Button
      label={action.label}
      variant={primary ? 'primary' : 'secondary'}
      icon="external-link"
      accessibilityHint="Opens the sender's page in the browser"
      onPress={() => {
        onOpenLink(action);
      }}
    />
  );
}

const styles = StyleSheet.create({
  body: { gap: space[3] },
  line: { flexDirection: 'row', alignItems: 'flex-start', gap: space[2] },
  lineText: { flex: 1 },
  facts: { gap: space[2] },
  fact: { flexDirection: 'row', gap: space[3] },
  factLabel: { width: 96 },
  factValue: { flex: 1 },
  guests: { gap: space[1] },
  guest: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space[2], minHeight: 28 },
  guestName: { flex: 1 },
  status: { flexDirection: 'row', alignItems: 'center', gap: space[1] },
  answers: { flexDirection: 'row', flexWrap: 'wrap', gap: space[2] },
  links: { gap: space[2] },
  item: { flexDirection: 'row', justifyContent: 'space-between', gap: space[3] },
  itemName: { flex: 1 },
});
