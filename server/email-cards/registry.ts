/**
 * The card types the server knows. Adding a type is one normalizer file in normalizers/ (it exports `normalizer`) and one line
 * here; the browser loads the renderer of the same name from web/js/views/mail/cards/types/<type>.js.
 */
import type { Normalizer } from './model.ts';

type NormalizerModule = { readonly normalizer: Normalizer };

const TYPES: Readonly<Record<string, () => Promise<NormalizerModule>>> = {
  calendar: () => import('./normalizers/calendar.ts'),
  order: () => import('./normalizers/order.ts'),
  parcel: () => import('./normalizers/parcel.ts'),
};

let loaded: Promise<readonly Normalizer[]> | undefined;

/** Every registered normalizer, loaded once. A normalizer whose `type` is not the name it is registered under is a mistake and fails here, at the first message. */
export function loadNormalizers(): Promise<readonly Normalizer[]> {
  loaded ??= Promise.all(
    Object.entries(TYPES).map(async ([type, load]) => {
      const { normalizer } = await load();
      if (normalizer.type !== type) throw new Error(`normalizer "${normalizer.type}" is registered as "${type}"`);
      return normalizer;
    }),
  );
  return loaded;
}
