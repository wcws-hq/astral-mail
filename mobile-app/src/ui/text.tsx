import { Text as NativeText, type TextProps as NativeTextProps, type TextStyle } from 'react-native';
import { useTheme } from '@/theme/provider';
import { MAX_FONT_SCALE, fontFamily, typography, type Palette, type TextVariant } from '@/theme/tokens';

export interface TextProps extends NativeTextProps {
  variant?: TextVariant;
  /** A palette key, or a literal color. */
  color?: keyof Palette | (string & {});
  align?: TextStyle['textAlign'];
}

/** Inter at weight 400 or 500. Text follows the OS font size, up to a cap that keeps layouts intact. */
export function Text({ variant = 'body', color = 'text', align, style, ...rest }: TextProps) {
  const { palette } = useTheme();
  const spec = typography[variant];
  const resolved = color in palette ? palette[color as keyof Palette] : color;
  return (
    <NativeText
      maxFontSizeMultiplier={MAX_FONT_SCALE}
      {...rest}
      style={[
        {
          fontFamily: fontFamily[spec.weight],
          fontSize: spec.fontSize,
          lineHeight: spec.lineHeight,
          letterSpacing: spec.letterSpacing,
          color: resolved,
          textAlign: align,
        },
        style,
      ]}
    />
  );
}
