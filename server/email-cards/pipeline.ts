/**
 * Message source in, cards out: MIME, then the three extractors, then the normalizers of the registry, then de-duplication.
 * Nothing here throws for bad input: a stage that cannot read its part contributes nothing.
 */
import { extractCalendars } from './extractors/ical.ts';
import { readPage } from './extractors/html.ts';
import { extractJsonLd } from './extractors/jsonld.ts';
import { extractMicrodata } from './extractors/microdata.ts';
import { readMessage } from './mime.ts';
import type { Card, CardSource, Entity, MessageContext, Normalizer } from './model.ts';
import { loadNormalizers } from './registry.ts';

/** Most cards one message shows. */
export const MAX_CARDS = 8;

export interface BuildOptions {
  readonly selfEmail: string;
  readonly proxyImage: (url: string) => string;
  readonly now?: number;
  /** The normalizers to try; the registry's unless a test names its own. */
  readonly normalizers?: readonly Normalizer[];
}

/** The size of a card's content, to keep the fuller copy when the same card was found twice. */
const weight = (card: Card): number => JSON.stringify(card).length;

/** Cards with the same id are one card; it lists every format it was found in and keeps the fuller copy. */
function mergeDuplicates(cards: readonly Card[]): Card[] {
  const byId = new Map<string, Card>();
  for (const card of cards) {
    const kept = byId.get(card.id);
    if (!kept) {
      byId.set(card.id, card);
      continue;
    }
    const [base, other] = weight(card) > weight(kept) ? [card, kept] : [kept, card];
    const sources: CardSource[] = [...new Set<CardSource>([...base.sources, ...other.sources])];
    byId.set(card.id, { ...base, sources, confidence: { hasAllRequired: true, duplicates: kept.confidence.duplicates + card.confidence.duplicates + 1 } });
  }
  return [...byId.values()];
}

/** Every entity the message's markup holds, calendar events first (they ask for an answer). */
async function entitiesOf(source: string | Uint8Array): Promise<{ entities: Entity[]; context: Pick<MessageContext, 'senderDomain' | 'baseUrl'> } | null> {
  const message = await readMessage(source);
  if (!message) return null;
  const entities: Entity[] = [];
  entities.push(...extractCalendars(message.calendars));
  let baseUrl: string | null = null;
  if (message.html !== '') {
    try {
      const page = readPage(message.html);
      baseUrl = page.base;
      entities.push(...extractJsonLd(page.jsonLd), ...extractMicrodata(page));
    } catch {
      // markup that cannot be read is markup without cards
    }
  }
  return { entities, context: { senderDomain: message.senderDomain, baseUrl } };
}

/** The cards of one message. */
export async function buildCards(source: string | Uint8Array, options: BuildOptions): Promise<Card[]> {
  const found = await entitiesOf(source);
  if (!found) return [];
  const context: MessageContext = { ...found.context, selfEmail: options.selfEmail.toLowerCase(), proxyImage: options.proxyImage, now: options.now ?? Date.now() };
  const normalizers = options.normalizers ?? (await loadNormalizers());
  const cards: Card[] = [];
  for (const entity of found.entities) {
    const normalizer = normalizers.find((candidate) => candidate.accepts(entity));
    if (!normalizer) continue;
    try {
      const card = normalizer.normalize(entity, context);
      if (card) cards.push(card);
    } catch {
      // a normalizer that fails on hostile input drops that card only
    }
  }
  return mergeDuplicates(cards).slice(0, MAX_CARDS);
}
