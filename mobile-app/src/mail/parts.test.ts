import { collectParts, imipBody, imipSegments, parseInvitation, headerAddresses } from './parts';

describe('message parts', () => {
  const tree = {
    type: 'UIxMailPartMixedViewer',
    content: [
      {
        type: 'UIxMailPartAlternativeViewer',
        preferredPart: 'text/html',
        content: [
          { type: 'UIxMailPartTextViewer', contentType: 'text/plain', content: 'plain' },
          { type: 'UIxMailPartHTMLViewer', contentType: 'text/html', content: '<p>html</p>' },
        ],
      },
      {
        type: 'UIxMailPartImageViewer',
        filename: 'a.png',
        size: '1 KB',
        viewURL: 'v',
        downloadURL: 'd',
        shouldDisplayAttachment: 1,
      },
      { type: 'UIxMailPartImageViewer', filename: 'hidden.png', shouldDisplayAttachment: 0 },
      {
        type: 'UIxMailPartLinkViewer',
        filename: 'b.pdf',
        extension: 'pdf',
        size: '2 KB',
        viewURL: 'v2',
        downloadURL: 'd2',
        shouldDisplayAttachment: 1,
      },
    ],
  };

  it('picks the preferred alternative and sorts leaves', () => {
    const result = collectParts(tree);
    expect(result.bodies).toStrictEqual([{ kind: 'html', html: '<p>html</p>' }]);
    expect(result.attachments.map((entry) => [entry.kind, entry.filename])).toStrictEqual([
      ['image', 'a.png'],
      ['file', 'b.pdf'],
    ]);
  });

  it('can list attachments with images first', () => {
    const swapped = { type: 'UIxMailPartMixedViewer', content: [tree.content[3], tree.content[1]] };
    expect(collectParts(swapped, { attachmentsFirst: true }).attachments.map((entry) => entry.kind)).toStrictEqual([
      'image',
      'file',
    ]);
  });

  it('reads the address and size from the card SOGo renders, which is all it sends for an Office file', () => {
    const base = '/SOGo/so/demo@example.test/Mail/0/folderINBOX/12/2';
    const content = `<md-card><div class="md-flex sg-attachment-size">2.8 MiB</div>
      <md-button class="sg-icon-button" href="${base}/Prices%20Oct%206%2C2025.xlsx" target="_blank"></md-button>
      <md-button class="sg-icon-button" href="${base}/asAttachment/Prices%20Oct%206%2C2025.xlsx"></md-button>
      <!-- DEBUG <a href="${base}/other.xlsx">x</a> --></md-card>`;
    const sent = {
      type: 'UIxMailPartLinkViewer',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      content,
      filename: 'Prices Oct 6,2025.xlsx',
    };
    expect(collectParts({ type: 'UIxMailPartMixedViewer', content: [sent] }).attachments).toStrictEqual([
      {
        kind: 'file',
        filename: 'Prices Oct 6,2025.xlsx',
        extension: '',
        size: '2.8 MiB',
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        viewUrl: `${base}/Prices%20Oct%206%2C2025.xlsx`,
        downloadUrl: `${base}/asAttachment/Prices%20Oct%206%2C2025.xlsx`,
      },
    ]);
  });

  it('reads signature and encryption status', () => {
    const signed = {
      type: 'UIxMailPartSignedViewer',
      'supports-smime': 1,
      valid: 1,
      message: 'ok',
      content: [{ type: 'UIxMailPartTextViewer', content: 'x' }],
    };
    expect(collectParts(signed).signed).toStrictEqual({ valid: true, message: 'ok' });
    const encrypted = { type: 'UIxMailPartEncryptedViewer', encrypted: 1, decrypted: 0, content: [] };
    expect(collectParts(encrypted).encrypted).toStrictEqual({ decrypted: false });
  });

  it('reads an invitation from the iCalendar part', () => {
    const content = `<md-card sg-imip="message" sg-imip-path="3/invite.ics"><md-button ng-click="iCalendarAction('accept')">Accept</md-button><md-button ng-click="iCalendarAction('decline')">Decline</md-button><md-button ng-click="iCalendarAction('accept')">Accept</md-button><!-- <md-button ng-click="iCalendarAction('hidden')"> --><p>Organizer <a href="mailto:s@x.com">Sophie</a> has invited you.</p><div class="pseudo-input-container"><label class="pseudo-input-label">Time</label><div>Friday &amp; Saturday<br/>10:00</div></div><div class="pseudo-input-container"><label class="pseudo-input-label">Location</label><div ng-non-bindable="">Room 3</div></div></md-card>`;
    const invitation = parseInvitation({
      content,
      participants: [{ name: 'Ann', email: 'a@x.com', partstat: 'accepted' }],
    });
    expect(invitation.actions).toStrictEqual(['accept', 'decline']);
    expect(invitation.path).toBe('3/invite.ics');
    expect(invitation.fields).toStrictEqual([
      { label: 'Time', value: 'Friday & Saturday\n10:00' },
      { label: 'Location', value: 'Room 3' },
    ]);
    expect(invitation.notes).toStrictEqual(['Organizer Sophie has invited you.']);
    expect(invitation.participants).toStrictEqual([{ name: 'Ann', email: 'a@x.com', status: 'accepted' }]);
    expect(imipSegments(invitation, 'accept')).toStrictEqual(['3', 'invite.ics', 'accept']);
    expect(imipBody('accept')).toBe(undefined);
    expect(imipBody('delegate', 'b@x.com')).toStrictEqual({ receiveUpdates: false, delegatedTo: 'b@x.com' });
    expect(parseInvitation({ content: '<p>nothing</p>' }).parseError).toBe(true);
  });
});

describe('header addresses', () => {
  it('normalises the address objects of a view response', () => {
    expect(
      headerAddresses({
        from: [{ name: 'Ann', email: 'ann@x.com' }],
        to: [{ email: 'b@x.com' }, null],
        'reply-to': [{ name: 'R', email: 'r@x.com' }],
      }),
    ).toStrictEqual({
      from: [{ name: 'Ann', email: 'ann@x.com' }],
      to: [
        { name: '', email: 'b@x.com' },
        { name: '', email: '' },
      ],
      cc: [],
      bcc: [],
      replyTo: [{ name: 'R', email: 'r@x.com' }],
    });
    expect(headerAddresses(null)).toStrictEqual({ from: [], to: [], cc: [], bcc: [], replyTo: [] });
  });
});
