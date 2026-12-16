import {
  addMember,
  buildListPayload,
  emptyList,
  listRecipients,
  memberFromSummary,
  memberFromText,
  parseGroupMembers,
  parseList,
  removeMember,
  validateList,
} from './lists';

describe('contact lists', () => {
  it('parses a list view response', () => {
    const list = parseList({
      id: 'l.vlf',
      pid: 'personal',
      c_cn: 'Team',
      description: 'Everyone',
      refs: [
        { reference: 'a.vcf', c_cn: 'Ann', email: 'ann@x.test' },
        { reference: 'b.vcf', c_cn: null, email: null },
      ],
    });
    expect(list.name).toBe('Team');
    expect(list.members).toHaveLength(2);
    expect(list.members[1]).toEqual({ id: 'b.vcf', name: '', email: '', sourceId: '' });
    expect(parseList({ id: 'x' }).name).toBe('Unnamed list');
  });

  it('parses typed member addresses', () => {
    expect(memberFromText('bob@x.test')).toEqual({ id: '', name: 'bob@x.test', email: 'bob@x.test', sourceId: '' });
    expect(memberFromText('"Bob Roe" <bob@x.test>')).toEqual({
      id: '',
      name: 'Bob Roe',
      email: 'bob@x.test',
      sourceId: '',
    });
    expect(memberFromText('Bob')).toBeNull();
    expect(memberFromText('<nobody>')).toBeNull();
  });

  it('adds members once and removes by index', () => {
    const ann = { id: 'a.vcf', name: 'Ann', email: 'ann@x.test', sourceId: '' };
    const typed = { id: '', name: 'ann@x.test', email: 'ANN@x.test', sourceId: '' };
    let members = addMember([], ann);
    members = addMember(members, typed);
    expect(members).toHaveLength(1);
    members = addMember(members, { id: '', name: 'Bob', email: 'bob@x.test', sourceId: '' });
    expect(members).toHaveLength(2);
    expect(removeMember(members, 0).map((member) => member.name)).toEqual(['Bob']);
    expect(emptyList('personal', [ann, ann, typed]).members).toHaveLength(1);
    expect(memberFromSummary({ id: 'g1', name: 'Gus', email: 'g@x.test', sourceId: 'gal' })).toEqual({
      id: 'g1',
      name: 'Gus',
      email: 'g@x.test',
      sourceId: 'gal',
    });
  });

  it('builds the list payload with only what the server reads', () => {
    const form = emptyList('personal', [
      { id: 'a.vcf', name: 'Ann', email: 'ann@x.test', sourceId: '' },
      { id: '', name: 'Bob', email: 'bob@x.test', sourceId: '' },
      { id: 'g1', name: 'Gus', email: 'g@x.test', sourceId: 'gal' },
    ]);
    form.name = ' Team ';
    const body = buildListPayload(form);
    expect(body.c_component).toBe('vlist');
    expect(body.c_cn).toBe('Team');
    expect(body.refs[0]).toEqual({ id: 'a.vcf', c_cn: 'Ann', email: 'ann@x.test', c_mail: 'ann@x.test' });
    expect('id' in (body.refs[1] ?? {})).toBe(false);
    expect(body.refs[2]?.sourceid).toBe('gal');
  });

  it('validates lists and collects recipients', () => {
    const form = emptyList('personal');
    expect(validateList(form).valid).toBe(false);
    form.name = 'Team';
    expect(validateList(form).valid).toBe(true);
    form.name = 'x'.repeat(256);
    expect(validateList(form).errors['name']).toMatch(/at most/);
    expect(
      listRecipients([
        { id: '', name: 'Ann', email: 'ann@x.test', sourceId: '' },
        { id: '', name: 'Ann', email: 'ANN@x.test', sourceId: '' },
        { id: '', name: 'No mail', email: '', sourceId: '' },
      ]),
    ).toEqual(['Ann <ann@x.test>']);
  });

  it('parses the members of a directory group', () => {
    const members = parseGroupMembers({
      members: [
        { c_uid: 'u1', c_cn: 'Una', emails: [{ value: 'una@x.test', type: 'work' }] },
        { c_uid: 'u2', c_cn: 'Two', emails: [] },
      ],
    });
    expect(members.map((member) => member.email)).toEqual(['una@x.test', '']);
    expect(parseGroupMembers(null)).toEqual([]);
  });
});
