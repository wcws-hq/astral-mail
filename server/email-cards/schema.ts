/** Small readers over SchemaThing values, shared by the normalizers of schema.org types. Every text goes through values.ts. */
import type { CardAction, Entity, MessageContext, SchemaThing, SchemaValue } from './model.ts';
import { cleanImageUrl, cleanText, cleanUrl, hostOf, sameOwner } from './values.ts';

const isThing = (value: SchemaValue | undefined): value is SchemaThing => typeof value === 'object';

/** True for a SchemaThing with at least one of `types` (for use as the `accepts` of a normalizer). */
export const isSchemaOf =
  (...types: readonly string[]) =>
  (entity: Entity): entity is SchemaThing =>
    entity.kind === 'schema' && entity.types.some((type) => types.includes(type));

/** All values of the first of `names` the thing has. */
export function valuesOf(thing: SchemaThing, ...names: readonly string[]): readonly SchemaValue[] {
  for (const name of names) {
    const found = thing.props.get(name);
    if (found && found.length > 0) return found;
  }
  return [];
}

export const thingsOf = (thing: SchemaThing, ...names: readonly string[]): SchemaThing[] => valuesOf(thing, ...names).filter(isThing);

export const firstThing = (thing: SchemaThing, ...names: readonly string[]): SchemaThing | undefined => thingsOf(thing, ...names)[0];

/** The text of a value: a string or number as it is, a thing by its `name`. */
function textOf(value: SchemaValue | undefined, max = 200): string | undefined {
  if (value === undefined || typeof value === 'boolean') return undefined;
  return isThing(value) ? textOf(valuesOf(value, 'name')[0], max) : cleanText(value, max);
}

export function firstText(thing: SchemaThing, names: readonly string[], max = 200): string | undefined {
  for (const name of names) {
    for (const value of valuesOf(thing, name)) {
      const text = textOf(value, max);
      if (text !== undefined) return text;
    }
  }
  return undefined;
}

/** The first plain value (not a thing) among `names`, uncleaned, for the number and date parsers. */
export function firstScalar(thing: SchemaThing, ...names: readonly string[]): string | number | undefined {
  for (const name of names) {
    for (const value of valuesOf(thing, name)) if (typeof value === 'string' || typeof value === 'number') return value;
  }
  return undefined;
}

/** An address from a string, or from a thing that carries one (an EntryPoint's url, an ImageObject's contentUrl). */
function urlOf(value: SchemaValue | undefined, base: string | null, image = false): string | undefined {
  const clean = image ? cleanImageUrl : cleanUrl;
  if (typeof value === 'string') return clean(value, base);
  if (!isThing(value)) return undefined;
  for (const name of ['url', 'contentUrl', 'target', 'urlTemplate']) {
    for (const inner of valuesOf(value, name)) {
      const found = typeof inner === 'string' && inner.includes('{') ? undefined : urlOf(inner, base, image);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

export function firstUrl(thing: SchemaThing, names: readonly string[], base: string | null, image = false): string | undefined {
  for (const name of names) {
    for (const value of valuesOf(thing, name)) {
      const url = urlOf(value, base, image);
      if (url !== undefined) return url;
    }
  }
  return undefined;
}

/** A link action for `url`, with the host and whether it is the sender's own domain filled in. */
export function linkAction(label: string, url: string, context: MessageContext, options: { readonly kind?: 'primary' | 'secondary'; readonly type?: 'link' | 'track' | 'join' } = {}): CardAction {
  const host = hostOf(url);
  return { label, kind: options.kind ?? 'primary', type: options.type ?? 'link', url, host, sameDomain: sameOwner(host, context.senderDomain) };
}

/** The enumeration name of a value such as `http://schema.org/OrderProcessing` or `OrderProcessing`. */
export function enumerationName(value: SchemaValue | undefined): string | undefined {
  const text = typeof value === 'string' ? value : isThing(value) ? textOf(value) : undefined;
  const last = text?.trim().split(/[/#]/).pop();
  return last !== undefined && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(last) ? last : undefined;
}

/** True when every link of the card belongs to the sender's own domain (a card with no links has nothing to doubt). */
export function linksMatchSender(actions: readonly CardAction[]): boolean {
  return actions.every((action) => action.url === null || action.sameDomain);
}
