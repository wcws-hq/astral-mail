import { fingerprint, stableStringify } from './canon';

describe('stableStringify', () => {
  it('sorts keys at every depth', () => {
    expect(stableStringify({ b: 1, a: { d: 2, c: [{ z: 1, y: 2 }] } })).toBe('{"a":{"c":[{"y":2,"z":1}],"d":2},"b":1}');
  });

  it('leaves out undefined object values and turns undefined array entries into null', () => {
    expect(stableStringify({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(stableStringify([1, undefined, 3])).toBe('[1,null,3]');
    expect(stableStringify(undefined)).toBe('null');
  });

  it('keeps list order and writes scalars like JSON', () => {
    expect(stableStringify(['b', 'a'])).toBe('["b","a"]');
    expect(stableStringify({ s: 'quote " and \\ and \u00e9', n: null, t: true, x: 1.5 })).toBe(
      '{"n":null,"s":"quote \\" and \\\\ and \u00e9","t":true,"x":1.5}',
    );
  });

  it('is the same for objects built in a different order', () => {
    expect(stableStringify({ a: 1, b: 2 })).toBe(stableStringify({ b: 2, a: 1 }));
  });
});

describe('fingerprint', () => {
  it('is the sha-256 of the stable JSON, in hex', () => {
    expect(fingerprint({})).toBe('44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a');
  });

  it('ignores key order and undefined fields, and notices a changed value or order of a list', () => {
    expect(fingerprint({ a: 1, b: [1, 2] })).toBe(fingerprint({ b: [1, 2], a: 1, c: undefined }));
    expect(fingerprint({ a: 1, b: [1, 2] })).not.toBe(fingerprint({ a: 1, b: [2, 1] }));
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });
});
