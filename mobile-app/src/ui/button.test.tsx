import { render, screen } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';
import { palettes } from '@/theme/tokens';
import { Button } from './button';

const background = (): string | undefined => {
  const style = screen.getByRole('button').props.style as unknown;
  const resolved =
    typeof style === 'function' ? (style as (state: { pressed: boolean }) => unknown)({ pressed: false }) : style;
  return (StyleSheet.flatten(resolved as never) as { backgroundColor?: string }).backgroundColor;
};

describe('Button', () => {
  it('is a solid fill when it can be used', async () => {
    await render(<Button label="Send" onPress={jest.fn()} variant="accent" />);
    expect(background()).toBe(palettes.dark.accent);
  });

  it('goes quiet and flat, not muddy, when a filled button is disabled', async () => {
    await render(<Button label="Send" onPress={jest.fn()} variant="accent" disabled />);
    expect(background()).toBe(palettes.dark.surface3);
    expect(screen.getByRole('button').props.accessibilityState).toMatchObject({ disabled: true });
  });

  it('keeps a loading filled button solid', async () => {
    await render(<Button label="Send" onPress={jest.fn()} loading />);
    expect(background()).toBe(palettes.dark.primary);
  });
});
