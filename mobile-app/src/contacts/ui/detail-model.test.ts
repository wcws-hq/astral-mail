import { must } from '@/mail/test-support';
import { actionPlans, cardDetail, formatBirthday, groupDetail, labelFor, listDetail } from './detail-model';
import { sampleCard, sampleList } from './fixtures';

describe('labels', () => {
  it('reads stored types as words', () => {
    expect(labelFor('cell', 'Phone')).toBe('Mobile');
    expect(labelFor('work,pref', 'Email')).toBe('Work');
    expect(labelFor('pref', 'Email')).toBe('Preferred');
    expect(labelFor('', 'Phone')).toBe('Phone');
    expect(labelFor('x-custom', 'Phone')).toBe('X-custom');
  });
});

describe('card detail', () => {
  it('builds every section from a full card', () => {
    const detail = cardDetail(sampleCard());
    expect(detail.name).toBe('Ada Lovelace');
    expect(detail.heroLines).toEqual(['Analytical Engines', 'Mathematician']);
    expect(detail.phones.map((row) => [row.label, row.value, row.href])).toEqual([
      ['Mobile', '+1 555 0100', 'tel:+15550100'],
      ['Work', '+1 555 0111', 'tel:+15550111'],
    ]);
    expect(detail.emails.map((row) => [row.label, row.href])).toEqual([
      ['Work', 'ada@engines.test'],
      ['Home', 'ada@home.test'],
    ]);
    expect(must(detail.addresses[0]).lines).toEqual(['1 Babbage Way', 'N1 9GU London', 'UK']);
    expect(must(detail.addresses[0]).href).toContain('https://maps.apple.com/?q=');
    expect(detail.birthday).toBe('December 10, 1815');
    expect(detail.notes).toBe('First programmer.');
    expect(detail.categories).toEqual(['Friends']);
  });

  it('only links web addresses that are safe', () => {
    const detail = cardDetail(sampleCard());
    expect(detail.urls.map((row) => row.href)).toEqual(['https://engines.test/ada', '']);
  });

  it('leaves empty sections empty so the screen can hide them', () => {
    const detail = cardDetail(
      sampleCard({
        org: '',
        title: '',
        phones: [],
        emails: [],
        urls: [],
        addresses: [],
        birthday: '',
        notes: [],
        categories: [],
      }),
    );
    expect(detail.heroLines).toEqual([]);
    expect(detail.phones).toEqual([]);
    expect(detail.emails).toEqual([]);
    expect(detail.urls).toEqual([]);
    expect(detail.addresses).toEqual([]);
    expect(detail.birthday).toBe('');
    expect(detail.notes).toBe('');
    expect(detail.categories).toEqual([]);
  });

  it('formats a birthday as the same day whatever the time zone', () => {
    expect(formatBirthday('2000-01-01')).toBe('January 1, 2000');
    expect(formatBirthday('')).toBe('');
    expect(formatBirthday('soon')).toBe('');
  });
});

describe('call, message and email', () => {
  it('asks which number or address when there are several', () => {
    const [call, message, email] = actionPlans(sampleCard());
    expect(must(call).kind).toBe('call');
    expect(must(call).choose).toBe(true);
    expect(must(call).options.map((option) => option.target)).toEqual(['tel:+15550100', 'tel:+15550111']);
    // Only the mobile number takes texts, so there is nothing to choose.
    expect(must(message).choose).toBe(false);
    expect(must(message).options.map((option) => option.target)).toEqual(['sms:+15550100']);
    expect(must(email).choose).toBe(true);
    expect(must(email).options.map((option) => option.target)).toEqual([
      'Ada Lovelace <ada@engines.test>',
      'Ada Lovelace <ada@home.test>',
    ]);
  });

  it('runs at once for one number or address', () => {
    const [call, , email] = actionPlans(
      sampleCard({
        phones: [{ type: 'work', value: '555 0111' }],
        emails: [{ type: 'work', value: 'ada@engines.test' }],
      }),
    );
    expect(must(call).enabled).toBe(true);
    expect(must(call).choose).toBe(false);
    expect(must(email).choose).toBe(false);
  });

  it('texts every number when none is a mobile', () => {
    const message = must(
      actionPlans(
        sampleCard({
          phones: [
            { type: 'work', value: '1' },
            { type: 'home', value: '2' },
          ],
        }),
      )[1],
    );
    expect(message.options).toHaveLength(2);
    expect(message.choose).toBe(true);
  });

  it('disables a button that has nothing to use', () => {
    const plans = actionPlans(sampleCard({ phones: [], emails: [] }));
    expect(plans.map((plan) => plan.enabled)).toEqual([false, false, false]);
    expect(plans.every((plan) => plan.options.length === 0 && !plan.choose)).toBe(true);
    const noDigits = actionPlans(sampleCard({ phones: [{ type: 'cell', value: 'ask Bo' }] }));
    expect(must(noDigits[0]).enabled).toBe(false);
  });
});

describe('group detail', () => {
  it('lists members, which can be opened, and the recipients for Email everyone', () => {
    const detail = listDetail(sampleList());
    expect(detail.name).toBe('Design team');
    expect(detail.description).toBe('People on the design side.');
    expect(detail.countLabel).toBe('2 members');
    expect(detail.members.map((member) => [member.name, member.openable])).toEqual([
      ['Ada Lovelace', true],
      ['Guest', false],
    ]);
    expect(detail.recipients).toEqual(['Ada Lovelace <ada@engines.test>', 'Guest <guest@elsewhere.test>']);
  });

  it('does not open the members of a directory group, and counts one member', () => {
    const detail = groupDetail('Staff', '', [{ id: 'uid1', name: '', email: 'x@y.test', sourceId: '' }], false);
    expect(detail.countLabel).toBe('1 member');
    expect(must(detail.members[0]).openable).toBe(false);
    expect(must(detail.members[0]).name).toBe('x@y.test');
  });
});
