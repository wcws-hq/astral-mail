/** Link targets for the actions on a contact: call, message, directions. */

/** A tel: link target that keeps only characters a phone number can hold. */
export function telHref(phone: string): string {
  const digits = phone.replace(/[^\d+*#,;]/g, '');
  return digits === '' ? '' : `tel:${digits}`;
}

/** An sms: link target for the same number. Pause and wait characters mean nothing to a text message and are dropped. */
export function smsHref(phone: string): string {
  const digits = phone.replace(/[^\d+]/g, '');
  return digits === '' ? '' : `sms:${digits}`;
}

/** A postal address as the lines of a map query. */
export interface MapAddress {
  street?: string;
  street2?: string;
  locality?: string;
  region?: string;
  postalcode?: string;
  country?: string;
}

/** A maps search link (the platform opens its own maps app) for an address, or '' when it has no place information. */
export function mapsHref(address: MapAddress): string {
  const query = [
    address.street,
    address.street2,
    [address.postalcode, address.locality].filter(Boolean).join(' '),
    address.region,
    address.country,
  ]
    .map((part) => (part ?? '').trim())
    .filter(Boolean)
    .join(', ');
  return query === '' ? '' : `https://maps.apple.com/?q=${encodeURIComponent(query)}`;
}
