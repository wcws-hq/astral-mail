import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AccessibilityInfo, useColorScheme } from 'react-native';
import { usePreferences } from '@/settings/preferences';
import { palettes, type Palette, type SchemeName } from './tokens';

export interface Theme {
  scheme: SchemeName;
  palette: Palette;
  /** True when the OS asks for less motion. Animations then jump instead of travelling. */
  reduceMotion: boolean;
}

const ThemeContext = createContext<Theme>({ scheme: 'dark', palette: palettes.dark, reduceMotion: false });

export function useReduceMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (active) setReduce(value);
    });
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduce);
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);
  return reduce;
}

/** Dark is the default when the OS has no preference. */
export function resolveScheme(appearance: 'system' | SchemeName, system: string | null | undefined): SchemeName {
  if (appearance !== 'system') return appearance;
  return system === 'light' ? 'light' : 'dark';
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const appearance = usePreferences((state) => state.appearance);
  const system = useColorScheme();
  const reduceMotion = useReduceMotion();
  const scheme = resolveScheme(appearance, system);
  const value = useMemo<Theme>(() => ({ scheme, palette: palettes[scheme], reduceMotion }), [scheme, reduceMotion]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): Theme {
  return useContext(ThemeContext);
}
