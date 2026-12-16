import { contrastRatio } from './contrast';
import { palettes, type SchemeName } from './tokens';

const SCHEMES: SchemeName[] = ['dark', 'light'];

describe('palette contrast', () => {
  for (const scheme of SCHEMES) {
    const p = palettes[scheme];
    describe(scheme, () => {
      const surfaces = { bg: p.bg, surface: p.surface, surface2: p.surface2, sidebar: p.sidebar };
      for (const [surfaceName, surface] of Object.entries(surfaces)) {
        it(`text, text2 and muted read on ${surfaceName}`, () => {
          expect(contrastRatio(p.text, surface)).toBeGreaterThanOrEqual(7);
          expect(contrastRatio(p.text2, surface)).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(p.muted, surface)).toBeGreaterThanOrEqual(4.5);
        });
        it(`accent, danger, green and orange text read on ${surfaceName}`, () => {
          for (const color of [p.accent, p.danger, p.green, p.orange])
            expect(contrastRatio(color, surface)).toBeGreaterThanOrEqual(4.5);
        });
      }
      it('labels on solid fills read', () => {
        expect(contrastRatio(p.onPrimary, p.primary)).toBeGreaterThanOrEqual(7);
        expect(contrastRatio(p.onAccent, p.accent)).toBeGreaterThanOrEqual(4.5);
      });
      it('accent text reads on its soft tint', () => {
        const tinted = (surface: string): number => contrastRatio(p.accent, blend(p.accentSoft, surface));
        expect(tinted(p.bg)).toBeGreaterThanOrEqual(4.5);
        expect(tinted(p.surface)).toBeGreaterThanOrEqual(4.5);
      });
    });
  }
});

/** The soft accent tint laid over a surface, as a solid color. */
function blend(rgba: string, surface: string): string {
  const match = /rgba\((\d+), (\d+), (\d+), ([\d.]+)\)/.exec(rgba);
  if (!match) throw new Error('not rgba');
  const alpha = Number(match[4]);
  const base = Number.parseInt(surface.slice(1), 16);
  const mixed = [16, 8, 0].map((shift, index) =>
    Math.round(Number(match[index + 1]) * alpha + ((base >> shift) & 255) * (1 - alpha)),
  );
  return `#${mixed.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}
