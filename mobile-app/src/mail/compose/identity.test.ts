import { collectIdentities } from '../compose-model';
import { must } from '../test-support';
import { identitiesFor, switchIdentity } from './identity';

const accounts = [
  {
    id: '0',
    identities: [
      { fullName: 'Demo', email: 'demo@x.com', signature: 'Old sig', isDefault: true, replyTo: '' },
      { fullName: 'Sales', email: 'sales@x.com', signature: 'New sig', replyTo: 'team@x.com' },
    ],
  },
  { id: '1', identities: [{ email: 'other@y.com' }] },
];
const identities = collectIdentities(accounts);
const demo = must(identities[0], 'demo');
const sales = must(identities[1], 'sales');
const defaults = { SOGoMailUseSignatureOnNew: 1, SOGoMailSignaturePlacement: 'below' };

describe('identitiesFor', () => {
  it('offers the identities of the draft account, or all when that account has none', () => {
    expect(identitiesFor(identities, '0')).toHaveLength(2);
    expect(identitiesFor(identities, '1')).toHaveLength(1);
    expect(identitiesFor(identities, '9')).toHaveLength(3);
  });
});

describe('switchIdentity', () => {
  it('replaces the old signature with the new one and takes the new Reply-To', () => {
    const result = switchIdentity({
      text: 'Hello\n-- \nOld sig',
      current: demo,
      next: sales,
      kind: 'new',
      defaults,
      simplified: false,
    });
    expect(result).toEqual({ text: 'Hello\n-- \nNew sig', from: 'Sales <sales@x.com>', replyTo: 'team@x.com' });
  });

  it('reads an HTML signature as text', () => {
    const html = { ...sales, signature: '<p>Hi<br>there</p>' };
    const result = switchIdentity({
      text: 'Hello',
      current: undefined,
      next: html,
      kind: 'new',
      defaults,
      simplified: false,
    });
    expect(result.text).toBe('Hello\n-- \nHi\nthere');
  });

  it('leaves the text alone when the preferences ask for no signature on this kind of message', () => {
    const result = switchIdentity({
      text: 'Hello',
      current: demo,
      next: sales,
      kind: 'forward',
      defaults,
      simplified: false,
    });
    expect(result.text).toBe('Hello');
    expect(result.from).toBe('Sales <sales@x.com>');
  });

  it('only changes the address of a draft that was HTML, and of one opened for editing', () => {
    for (const input of [
      { kind: 'new', simplified: true },
      { kind: 'draft', simplified: false },
    ]) {
      const result = switchIdentity({ text: 'Hello\n-- \nOld sig', current: demo, next: sales, defaults, ...input });
      expect(result.text).toBe('Hello\n-- \nOld sig');
      expect(result.from).toBe('Sales <sales@x.com>');
    }
  });
});
