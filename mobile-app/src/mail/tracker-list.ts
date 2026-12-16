/**
 * What counts as a tracker. The data is small and written by hand from publicly known hosts of email service
 * providers (open and click tracking), common ad and analytics pixels, and widely used tracking query parameters.
 * It is not exhaustive and not copied from any filter list: a tracker that is not here is still caught when it is a
 * 1x1 or hidden image (trackers.js). To add a provider, add one line to TRACKERS; to add a parameter, add it to
 * TRACKING_PARAMS or TRACKING_PREFIXES.
 */

export interface TrackerProvider {
  /** Display name of the company or product. */
  name: string;
  /** The domain shown to people ("Blocked 3 trackers from mailchimp.com"). */
  domain: string;
  /** Host names owned by the service; every sub-domain matches too. */
  hosts: string[];
  /** Only an embedded image from these hosts is tracking; a link to them is an ordinary link (social networks and search engines). */
  imageOnly: boolean;
}

const provider = (
  name: string,
  domain: string,
  hosts: string[],
  options: { imageOnly?: boolean } = {},
): TrackerProvider => ({
  name,
  domain,
  hosts,
  imageOnly: options.imageOnly === true,
});

/** cmail1.com ... cmail20.com: Campaign Monitor's tracking hosts are numbered. */
const numbered = (prefix: string, suffix: string, from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, index) => `${prefix}${from + index}${suffix}`);

export const TRACKERS: TrackerProvider[] = [
  // Newsletter and marketing platforms: open pixels and click redirects through hosts that exist only for tracking.
  provider('Mailchimp', 'mailchimp.com', ['list-manage.com', 'mandrillapp.com', 'rsgsv.net']),
  provider('SendGrid', 'sendgrid.net', ['sendgrid.net']),
  provider('Constant Contact', 'constantcontact.com', ['rs6.net', 'ccsend.com']),
  provider('HubSpot', 'hubspot.com', ['hubspotemail.net', 'hubspotlinks.com', 'hs-analytics.net', 'track.hubspot.com']),
  provider('Salesforce Marketing Cloud', 'exacttarget.com', ['exacttarget.com', 'exct.net']),
  provider('Pardot', 'pardot.com', ['pi.pardot.com']),
  provider('Klaviyo', 'klaviyo.com', [
    'klaviyomail.com',
    'klclick.com',
    'klclick1.com',
    'klclick2.com',
    'klclick3.com',
  ]),
  provider('Brevo', 'brevo.com', ['sibautomation.com', 'sendibt2.com', 'sendibt3.com', 'r.sendinblue.com']),
  provider('Campaign Monitor', 'createsend.com', [
    'createsend.com',
    'createsend1.com',
    ...numbered('cmail', '.com', 1, 20),
  ]),
  provider('ActiveCampaign', 'activecampaign.com', ['acemlna.com', 'acemlnb.com', 'acemlnc.com', 'acemlnd.com']),
  provider('Marketo', 'marketo.com', ['mktoresp.com']),
  provider('Mailjet', 'mailjet.com', ['mjt.lu']),
  provider('Customer.io', 'customer.io', ['customeriomail.com']),
  provider('Braze', 'braze.com', ['appboy.com']),
  provider('Iterable', 'iterable.com', ['links.iterable.com']),
  provider('SparkPost', 'sparkpost.com', ['sparkpostmail.com', 'sparkpostmail1.com', 'spgo.io']),
  provider('Postmark', 'postmarkapp.com', ['pstmrk.it']),
  provider('Amazon SES', 'awstrack.me', ['awstrack.me']),
  provider('MailerLite', 'mailerlite.com', ['mlsend.com']),
  provider('Substack', 'substack.com', ['email.substack.com', 'mg1.substack.com']),
  provider('beehiiv', 'beehiiv.com', ['link.mail.beehiiv.com']),
  provider('Kit (ConvertKit)', 'convertkit.com', ['convertkit-mail.com', 'convertkit-mail2.com']),
  provider('Intercom', 'intercom.io', ['intercom-mail.com', 'intercom-clicks.com']),
  provider('Shopify Email', 'shopifyemail.com', ['shopifyemail.com']),
  provider('SendPulse', 'sendpulse.com', ['stat-pulse.com']),
  provider('Omnisend', 'omnisend.com', ['omnisrc.com']),
  provider('Emarsys', 'emarsys.com', ['emarsys.net']),
  provider('Dotdigital', 'dotdigital.com', ['dmtrk.net']),
  // Tools that add open tracking to personal and sales email. Their own sites are ordinary sites, so only images count.
  provider('Litmus', 'litmus.com', ['litmus.com', 'emltrk.com'], { imageOnly: true }),
  provider('Yesware', 'yesware.com', ['yesware.com'], { imageOnly: true }),
  provider('Mailtrack', 'mailtrack.io', ['mailtrack.io'], { imageOnly: true }),
  provider('Mixmax', 'mixmax.com', ['mixmax.com'], { imageOnly: true }),
  provider('Salesloft', 'salesloft.com', ['salesloft.com'], { imageOnly: true }),
  provider('Outreach', 'outreach.io', ['outreach.io'], { imageOnly: true }),
  provider('Lemlist', 'lemlist.com', ['lemlist.com'], { imageOnly: true }),
  provider('Mailshake', 'mailshake.com', ['mailshake.com'], { imageOnly: true }),
  provider('Mailgun', 'mailgun.org', ['mailgun.org'], { imageOnly: true }),
  provider('GetResponse', 'getresponse.com', ['getresponse.com'], { imageOnly: true }),
  provider('Drip', 'getdrip.com', ['getdrip.com'], { imageOnly: true }),
  provider('Cheetah Digital', 'cheetahmail.com', ['cheetahmail.com'], { imageOnly: true }),
  // Ad and analytics pixels. A link to these sites is just a link, so only images count.
  provider('Google Analytics', 'google-analytics.com', ['google-analytics.com', 'googletagmanager.com'], {
    imageOnly: true,
  }),
  provider('Google Ads', 'doubleclick.net', ['doubleclick.net', 'googleadservices.com', 'googlesyndication.com'], {
    imageOnly: true,
  }),
  provider('Meta pixel', 'facebook.com', ['facebook.com', 'facebook.net'], { imageOnly: true }),
  provider('LinkedIn Insight', 'linkedin.com', ['px.ads.linkedin.com', 'linkedin.com'], { imageOnly: true }),
  provider('Microsoft Advertising', 'bing.com', ['bat.bing.com'], { imageOnly: true }),
  provider('X Ads', 'twitter.com', ['analytics.twitter.com', 'ads-twitter.com'], { imageOnly: true }),
  provider('TikTok pixel', 'tiktok.com', ['analytics.tiktok.com'], { imageOnly: true }),
  provider('Pinterest tag', 'pinterest.com', ['ct.pinterest.com'], { imageOnly: true }),
];

/** Host name -> provider, for the hosts above. */
const BY_HOST = new Map<string, TrackerProvider>(
  TRACKERS.flatMap((entry) => entry.hosts.map((host): [string, TrackerProvider] => [host, entry])),
);

/**
 * The known provider for a host name (matching its sub-domains too), or null.
 */
export function findTracker(host: string): TrackerProvider | null {
  const labels = String(host).toLowerCase().replace(/\.$/, '').split('.');
  for (let start = 0; start < labels.length - 1; start += 1) {
    const found = BY_HOST.get(labels.slice(start).join('.'));
    if (found) return found;
  }
  return null;
}

/** Second-level registries where the registrable domain has three labels (example.co.uk). */
const TWO_PART_SUFFIXES = new Set([
  'co.uk',
  'org.uk',
  'ac.uk',
  'gov.uk',
  'com.au',
  'net.au',
  'org.au',
  'co.nz',
  'co.jp',
  'ne.jp',
  'com.br',
  'com.mx',
  'com.tr',
  'co.in',
  'co.za',
  'com.sg',
  'com.hk',
  'com.cn',
  'com.ar',
]);

/**
 * The domain a host belongs to, as people know it: "click.news.example.co.uk" -> "example.co.uk". Not a full public
 * suffix list; for the few suffixes it does not know it errs towards the shorter domain.
 */
export function registrableDomain(host: string): string {
  const labels = String(host).toLowerCase().replace(/\.$/, '').split('.').filter(Boolean);
  if (labels.length <= 2) return labels.join('.');
  const keep = TWO_PART_SUFFIXES.has(labels.slice(-2).join('.')) ? 3 : 2;
  return labels.slice(-keep).join('.');
}

/** Query parameters that only exist to follow a person between mails and sites. */
const TRACKING_PARAMS = new Set([
  'fbclid',
  'gclid',
  'gclsrc',
  'dclid',
  'gbraid',
  'wbraid',
  'msclkid',
  'yclid',
  'twclid',
  'ttclid',
  'li_fat_id',
  'igshid',
  'epik',
  'mc_eid',
  'mc_cid',
  '_hsenc',
  '_hsmi',
  '__hstc',
  '__hssc',
  '__hsfp',
  'hsctatracking',
  'mkt_tok',
  'vero_id',
  'vero_conv',
  'oly_enc_id',
  'oly_anon_id',
  '_openstat',
  'wickedid',
  'elqtrackid',
  'elqtrack',
  'rb_clickid',
  'ml_subscriber',
  'ml_subscriber_hash',
  '_ga',
  '_gl',
]);

/** Parameter families: everything that starts with one of these (utm_source, utm_medium, utm_campaign...). */
const TRACKING_PREFIXES = ['utm_', 'hsa_', 'pk_', 'mtm_', 'matomo_'];

/**
 * True for a tracking query parameter name.
 */
export function isTrackingParam(name: string): boolean {
  const lower = String(name).toLowerCase();
  return TRACKING_PARAMS.has(lower) || TRACKING_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

const decodeName = (raw: string): string => {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
};

/**
 * Removes tracking parameters from a web link. The rest of the address is kept byte for byte (the query is edited as
 * text, not rebuilt), so signed or encoded links keep working. Anything that is not http or https comes back as it was.
 * `removed` lists the parameter names that were taken out.
 */
export function cleanTrackingParams(link: unknown): { url: string; removed: string[] } {
  const text = String(link);
  if (!/^https?:\/\//i.test(text.trim())) return { url: text, removed: [] };
  const hashAt = text.indexOf('#');
  const beforeHash = hashAt === -1 ? text : text.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : text.slice(hashAt);
  const queryAt = beforeHash.indexOf('?');
  if (queryAt === -1) return { url: text, removed: [] };
  const removed: string[] = [];
  const kept = beforeHash
    .slice(queryAt + 1)
    .split('&')
    .filter((pair) => {
      if (pair === '') return false;
      const name = decodeName(pair.split('=')[0] ?? '');
      if (!isTrackingParam(name)) return true;
      removed.push(name.toLowerCase());
      return false;
    });
  if (removed.length === 0) return { url: text, removed };
  const base = beforeHash.slice(0, queryAt);
  return { url: `${base}${kept.length > 0 ? `?${kept.join('&')}` : ''}${hash}`, removed };
}
