import { MAX_RECENT, addRecent, clearRecent, loadRecent, saveRecent } from './recent-searches';

describe('recent searches', () => {
  it('puts the newest first and drops an earlier copy, ignoring case', () => {
    expect(addRecent(['invoice', 'Acme'], 'acme')).toEqual(['acme', 'invoice']);
  });

  it('drops an earlier search that the new one only extends', () => {
    expect(addRecent(['inv', 'Acme'], 'invoice')).toEqual(['invoice', 'Acme']);
    expect(addRecent(['invoice'], 'inv')).toEqual(['inv', 'invoice']);
  });

  it('keeps the last eight', () => {
    let list: string[] = [];
    for (let index = 0; index < 12; index += 1) list = addRecent(list, `${String.fromCharCode(97 + index)}${index}`);
    expect(list).toHaveLength(MAX_RECENT);
    expect(list[0]).toBe('l11');
  });

  it('ignores blank text', () => {
    expect(addRecent(['a'], '   ')).toEqual(['a']);
  });

  it('saves, loads and clears on the device', () => {
    saveRecent(['one', 'two']);
    expect(loadRecent()).toEqual(['one', 'two']);
    clearRecent();
    expect(loadRecent()).toEqual([]);
  });
});
