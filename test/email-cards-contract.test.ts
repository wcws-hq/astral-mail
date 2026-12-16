import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { loadNormalizers } from '../server/email-cards/registry.ts';

const TYPES = new URL('../web/js/views/mail/cards/types/', import.meta.url);

describe('server types and browser renderers', () => {
  it('every registered type has a renderer file of the same name, and every renderer has a normalizer', async () => {
    const registered = (await loadNormalizers()).map((normalizer) => normalizer.type).sort();
    const renderers = readdirSync(TYPES)
      .filter((name) => name.endsWith('.js'))
      .map((name) => name.slice(0, -'.js'.length))
      .sort();
    assert.deepEqual(renderers, registered);
  });

  it('each renderer declares the type it is named after, an accent, an icon and a render function', async () => {
    for (const name of readdirSync(TYPES).filter((file) => file.endsWith('.js'))) {
      const module = (await import(pathToFileURL(new URL(name, TYPES).pathname).href)) as Record<string, unknown>;
      assert.equal(module['type'], name.slice(0, -'.js'.length), name);
      assert.equal(typeof module['accent'], 'string', name);
      assert.equal(typeof module['icon'], 'string', name);
      assert.equal(typeof module['render'], 'function', name);
    }
  });
});
