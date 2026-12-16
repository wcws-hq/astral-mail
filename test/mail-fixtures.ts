export interface RawOptions {
  readonly from?: string;
  readonly to?: string;
  readonly subject: string;
  readonly messageId: string;
  readonly inReplyTo?: string;
  readonly references?: string;
  /** Length of an `X-Padding` header written before the others, to make the header block large. */
  readonly padding?: number;
}

/** A small RFC 5322 message for the fake IMAP server. */
export function raw(options: RawOptions): string {
  return [
    `From: ${options.from ?? 'bob@example.test'}`,
    ...(options.padding ? [`X-Padding: ${'x'.repeat(options.padding)}`] : []),
    `To: ${options.to ?? 'alice@example.test'}`,
    `Subject: ${options.subject}`,
    `Message-ID: ${options.messageId}`,
    ...(options.inReplyTo ? [`In-Reply-To: ${options.inReplyTo}`] : []),
    ...(options.references ? [`References: ${options.references}`] : []),
    'Date: Tue, 01 Jan 2030 12:00:00 +0000',
    '',
    'Body text that is never read.',
    '',
  ].join('\r\n');
}
