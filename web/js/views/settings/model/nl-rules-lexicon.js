/**
 * Words the plain-language rule parser knows (nl-rules-parser.js). Everything here is data: the parser has no
 * network, no model and no guessing beyond these lists.
 */

/**
 * Subject words for common kinds of mail. Each set is short and specific on purpose: a rule that also catches
 * unrelated mail is worse than one that misses a few messages, and the person can edit the words in the preview.
 */
export const KEYWORD_SETS = {
  receipts: { label: 'receipts', words: ['receipt', 'invoice', 'order confirmation', 'payment received'], aliases: ['receipt', 'receipts'] },
  invoices: { label: 'invoices', words: ['invoice'], aliases: ['invoice', 'invoices'] },
  orders: { label: 'orders', words: ['order confirmation', 'your order'], aliases: ['order', 'orders'] },
  shipping: { label: 'shipping updates', words: ['has shipped', 'tracking number', 'out for delivery'], aliases: ['shipping', 'shipment', 'shipments', 'delivery', 'deliveries'] },
  newsletters: { label: 'newsletters', words: ['newsletter', 'digest'], aliases: ['newsletter', 'newsletters', 'digest', 'digests'] },
  promotions: { label: 'promotions', words: ['% off', 'discount', 'special offer', 'limited time'], aliases: ['promotion', 'promotions', 'promo', 'promos', 'deal', 'deals', 'discounts', 'coupons', 'coupon'] },
  statements: { label: 'statements', words: ['statement'], aliases: ['statement', 'statements'] },
  bookings: { label: 'bookings', words: ['booking confirmation', 'reservation', 'itinerary', 'boarding pass'], aliases: ['booking', 'bookings', 'reservation', 'reservations', 'itinerary', 'itineraries'] },
  codes: { label: 'verification codes', words: ['verification code', 'security code', 'one-time code'], aliases: ['otp', 'otps'] },
  resets: { label: 'password resets', words: ['password reset', 'reset your password'], aliases: [] },
  invitations: { label: 'invitations', words: ['invitation'], aliases: ['invitation', 'invitations', 'invite', 'invites'] },
  renewals: { label: 'renewals', words: ['renewal', 'subscription'], aliases: ['renewal', 'renewals', 'subscription', 'subscriptions'] },
};

/** Alias word to the key of its keyword set. */
export const KEYWORD_ALIASES = new Map(Object.entries(KEYWORD_SETS).flatMap(([key, set]) => set.aliases.map((alias) => [alias, key])));

/** People words that cannot be turned into an address without the person saying who they are. */
export const RELATION_WORDS = new Set([
  'boss', 'manager', 'supervisor', 'wife', 'husband', 'partner', 'spouse', 'mom', 'mum', 'mother', 'dad', 'father', 'brother', 'sister', 'son', 'daughter',
  'friend', 'friends', 'colleague', 'colleagues', 'coworker', 'coworkers', 'team', 'client', 'clients', 'landlord', 'doctor', 'accountant', 'lawyer', 'teacher', 'family', 'ceo', 'bank',
]);

/** Verbs, with the kind of action they start. Single words only; multi-word forms are handled by the parser. */
export const VERBS = new Map([
  ...['move', 'moves', 'file', 'put', 'place', 'route', 'store', 'shift', 'transfer', 'archive', 'sort', 'deliver', 'dump'].map((word) => [word, 'move']),
  ...['forward', 'fwd', 'redirect', 'resend'].map((word) => [word, 'forward']),
  ...['send'].map((word) => [word, 'send']),
  ...['mark'].map((word) => [word, 'mark']),
  ...['flag', 'star'].map((word) => [word, 'flag']),
  ...['label', 'tag', 'categorize', 'categorise'].map((word) => [word, 'label']),
  ...['delete', 'trash', 'remove', 'bin', 'erase'].map((word) => [word, 'delete']),
  ...['discard', 'drop', 'destroy', 'wipe', 'purge'].map((word) => [word, 'discard']),
  ...['stop', 'halt'].map((word) => [word, 'stop']),
  ...['keep', 'leave'].map((word) => [word, 'keep']),
]);

/** Verbs that are ordinary nouns or names too ("Mark", "file", "mail", "email"): only read as verbs at the start of a phrase. */
export const AMBIGUOUS_VERBS = new Set(['file', 'put', 'place', 'route', 'store', 'shift', 'transfer', 'sort', 'deliver', 'dump', 'bin', 'star', 'tag', 'mark', 'send', 'drop', 'label', 'leave', 'archive', 'remove', 'keep', 'trash']);

/** Typos of short words, which are too short for the general spelling tolerance. */
export const TYPOS = new Map([
  ['mvoe', 'move'], ['moev', 'move'], ['mov', 'move'], ['flga', 'flag'], ['falg', 'flag'], ['mrak', 'mark'], ['amrk', 'mark'], ['stpo', 'stop'], ['sotp', 'stop'],
  ['delte', 'delete'], ['dlete', 'delete'], ['deleet', 'delete'], ['delet', 'delete'], ['forwrd', 'forward'], ['foward', 'forward'], ['fowrard', 'forward'], ['labl', 'label'], ['labell', 'label'], ['lebel', 'label'], ['lable', 'label'],
  ['subjet', 'subject'], ['sbject', 'subject'], ['subjct', 'subject'], ['frm', 'from'], ['form', 'from'], ['fro', 'from'], ['atachment', 'attachment'], ['atachments', 'attachments'], ['attachement', 'attachment'], ['attachements', 'attachments'],
  ['raed', 'read'], ['reed', 'read'], ['rad', 'read'], ['mesages', 'messages'], ['mesage', 'message'], ['emial', 'email'], ['emials', 'emails'], ['contian', 'contain'], ['contians', 'contains'], ['containg', 'containing'],
]);

/** Words around conditions and actions that carry no meaning of their own. */
export const FILLER = new Set([
  'please', 'pls', 'kindly', 'can', 'could', 'you', 'would', 'will', 'i', 'we', 'want', 'wish', 'like', 'need', 'to', 'a', 'an', 'the', 'my', 'our', 'me', 'it', 'its', 'them', 'they', 'those', 'these', 'that', 'this', 'so', 'just', 'also', 'always', 'automatically', 'auto', 'every', 'time', 'whenever', 'when', 'if', 'once', 'where', 'which', 'who', 'whose', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'has', 'have', 'had', 'having', 'of', 'any', 'new', 'incoming', 'future', 'all', 'every', 'each', 'rule', 'rules', 'filter', 'filters', 'create', 'make', 'add', 'set', 'up', 'setup', 'for', 'on', 'at', 'then', 'and', 'or', 'but', 'as', 'with', 'in', 'into', 'onto', 'by', 'from', 'than', 'else', 'now', 'there', 'here', 'only', 'ever', 'still', 'too', 'back', 'whatever', 'anything', 'everything', 'something', 'message', 'messages', 'mail', 'mails', 'email', 'emails', 'e-mail', 'e-mails', 'mails', 'letters', 'stuff', 'things', 'ones', 'one', 'incoming', 'coming', 'arriving', 'arrives', 'arrive', 'comes', 'come', 'lands', 'land', 'received', 'receive', 'get', 'gets', 'got', 'inbox', 'folder', 'mailbox', 'directory',
  'permanently', 'forever', 'completely', 'irreversibly', 'good', 'copy', 'copies', 'original', 'originals', 'rid', 'away', 'out',
]);

/** Words that mean "every message" when no condition is given. */
export const ALL_WORDS = new Set(['everything', 'all', 'every', 'anything', 'each']);

/** Mail words that make "all" an actual statement about all messages ("all mail", "everything"). */
export const MAIL_NOUNS = new Set(['mail', 'mails', 'email', 'emails', 'message', 'messages', 'e-mail', 'e-mails', 'letters', 'stuff', 'incoming']);

/** What "mark ... as <status>" can mean. Values are the flag arguments the Settings editor offers (FLAG_CHOICES). */
export const STATUS_WORDS = new Map([
  ['read', 'seen'], ['seen', 'seen'], ['opened', 'seen'], ['reed', 'seen'],
  ['unread', 'unread'], ['unseen', 'unread'], ['new', 'unread'],
  ['important', 'flagged'], ['flagged', 'flagged'], ['starred', 'flagged'], ['favorite', 'flagged'], ['favourite', 'flagged'], ['urgent', 'flagged'], ['priority', 'flagged'],
  ['spam', 'junk'], ['junk', 'junk'], ['phishing', 'junk'],
  ['answered', 'answered'], ['replied', 'answered'],
  ['deleted', 'deleted'],
]);

/** Fixed example phrasings shown when a sentence cannot be understood. */
export const EXAMPLES = [
  'Move receipts to Finance',
  'Mark emails from newsletter@example.com as read',
  'If the subject has "invoice" and it has an attachment, move it to Billing',
];
