import { emptyList, memberFromSummary } from '../lists';
import { must } from '@/mail/test-support';
import { sampleList, summary } from './fixtures';
import { addTypedMember, isListDirty, memberDetail, memberSuggestions } from './group-model';

describe('suggestions', () => {
  const ada = summary('Ada Lovelace', { c_mail: 'ada@engines.test' });
  const results = [
    ada,
    summary('Ada Lovelace', { c_mail: 'ADA@engines.test', id: 'dup.vcf' }),
    summary('No Address'),
    summary('Design team', { c_component: 'vlist', c_mail: 'team@x.test' }),
    summary('Staff', { isgroup: 1, c_mail: 'staff@x.test' }),
    summary('Alan Turing', { c_mail: 'alan@bletchley.test' }),
  ];

  it('suggests people with an address once each, never groups', () => {
    expect(memberSuggestions(results, []).map((member) => member.email)).toEqual([
      'ada@engines.test',
      'alan@bletchley.test',
    ]);
  });

  it('leaves out people who are already members', () => {
    const members = [memberFromSummary(ada)];
    expect(memberSuggestions(results, members).map((member) => member.name)).toEqual(['Alan Turing']);
  });

  it('suggests at most six', () => {
    const many = Array.from({ length: 10 }, (_unused, index) => summary(`P${index}`, { c_mail: `p${index}@x.test` }));
    expect(memberSuggestions(many, [])).toHaveLength(6);
  });
});

describe('typed members', () => {
  it('adds an address and a named address', () => {
    const first = addTypedMember([], 'sam@example.com');
    expect(first.problem).toBe('');
    expect(first.members).toEqual([{ id: '', name: 'sam@example.com', email: 'sam@example.com', sourceId: '' }]);
    const second = addTypedMember(first.members, 'Pat Doe <pat@example.com>');
    expect(must(second.members[1]).name).toBe('Pat Doe');
  });

  it('says why nothing was added', () => {
    expect(addTypedMember([], 'sam at example').problem).toBe('Enter an email address, like name@example.com.');
    const once = addTypedMember([], 'sam@example.com').members;
    const twice = addTypedMember(once, 'SAM@example.com');
    expect(twice.problem).toBe('SAM@example.com is already in this group.');
    expect(twice.members).toBe(once);
  });
});

describe('changes', () => {
  it('is dirty when the name, description or members change', () => {
    const initial = sampleList();
    expect(isListDirty(initial, { ...initial })).toBe(false);
    expect(isListDirty(initial, { ...initial, name: 'Design' })).toBe(true);
    expect(isListDirty(initial, { ...initial, description: 'x' })).toBe(true);
    expect(isListDirty(initial, { ...initial, members: initial.members.slice(1) })).toBe(true);
    expect(isListDirty(emptyList('personal'), emptyList('personal'))).toBe(false);
  });

  it('shows the address under a name, but not twice', () => {
    expect(memberDetail({ id: '', name: 'Ada', email: 'ada@x.test', sourceId: '' })).toBe('ada@x.test');
    expect(memberDetail({ id: '', name: 'ada@x.test', email: 'ada@x.test', sourceId: '' })).toBe('');
  });
});
