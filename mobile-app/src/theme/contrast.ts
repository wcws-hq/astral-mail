/** WCAG contrast of two colors given as #rrggbb, or rgba() over a known background. */

function channels(color: string, over?: string): [number, number, number] {
  const rgba = /^rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)$/.exec(color);
  if (rgba) {
    const alpha = Number(rgba[4]);
    const base = over ? channels(over) : ([0, 0, 0] as [number, number, number]);
    return [0, 1, 2].map((index) => Math.round(Number(rgba[index + 1]) * alpha + (base[index] ?? 0) * (1 - alpha))) as [
      number,
      number,
      number,
    ];
  }
  const value = Number.parseInt(color.replace('#', ''), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function luminance(rgb: [number, number, number]): number {
  const [r, g, b] = rgb.map((channel) => {
    const unit = channel / 255;
    return unit <= 0.03928 ? unit / 12.92 : ((unit + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(foreground: string, background: string): number {
  const bg = channels(background);
  const [light, dark] = [luminance(channels(foreground, background)), luminance(bg)].sort((a, b) => b - a) as [
    number,
    number,
  ];
  return (light + 0.05) / (dark + 0.05);
}
