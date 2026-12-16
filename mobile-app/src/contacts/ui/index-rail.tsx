import { useRef, useState } from 'react';
import { StyleSheet, View, type AccessibilityActionEvent, type GestureResponderEvent } from 'react-native';
import { useTheme } from '@/theme/provider';
import { radius } from '@/theme/tokens';
import { Text } from '@/ui';
import type { IndexLetter } from '../sections';
import { railLetterAt, stepLetter } from './list-model';

const MIN_CELL = 11;
const MAX_CELL = 18;
const RAIL_WIDTH = 28;
const BUBBLE = 56;
const JUMP_PREFIX = 'jump-';

interface IndexRailProps {
  letters: IndexLetter[];
  /** The letter of the section on screen. */
  active: string;
  /** Height the rail may use; the letters shrink to fit and the rail hides when they would be unreadable. */
  height: number;
  onSelect: (letter: string) => void;
}

/**
 * The A-Z strip at the right edge. Touching or dragging along it jumps to that section, with the letter shown large while
 * the finger is down. Screen readers get one adjustable control (swipe up and down steps through the letters that have
 * contacts) and a "Jump to B" action for each of them.
 */
export function IndexRail({ letters, active, height, onSelect }: IndexRailProps) {
  const { palette } = useTheme();
  const [touching, setTouching] = useState('');
  const last = useRef('');
  const cell = Math.min(MAX_CELL, Math.floor(height / Math.max(letters.length, 1)));
  if (letters.length === 0 || cell < MIN_CELL) return null;

  const pick = (event: GestureResponderEvent): void => {
    const letter = railLetterAt(event.nativeEvent.locationY, cell, letters);
    if (letter === '' || letter === last.current) return;
    last.current = letter;
    setTouching(letter);
    onSelect(letter);
  };
  const release = (): void => {
    last.current = '';
    setTouching('');
  };
  const act = (event: AccessibilityActionEvent): void => {
    const name = event.nativeEvent.actionName;
    if (name === 'increment' || name === 'decrement')
      onSelect(stepLetter(letters, active, name === 'increment' ? 1 : -1));
    else if (name.startsWith(JUMP_PREFIX)) onSelect(name.slice(JUMP_PREFIX.length));
  };

  return (
    <View style={styles.layer} pointerEvents="box-none">
      {touching !== '' ? (
        <View
          pointerEvents="none"
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.bubble, { backgroundColor: palette.surface2, borderColor: palette.border }]}
          testID="rail-bubble"
        >
          <Text variant="display">{touching}</Text>
        </View>
      ) : null}
      <View
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel="Alphabet index"
        accessibilityValue={{ text: active }}
        accessibilityActions={[
          { name: 'increment' },
          { name: 'decrement' },
          ...letters
            .filter((entry) => entry.enabled)
            .map((entry) => ({ name: `${JUMP_PREFIX}${entry.letter}`, label: `Jump to ${entry.letter}` })),
        ]}
        onAccessibilityAction={act}
        onStartShouldSetResponder={() => true}
        onMoveShouldSetResponder={() => true}
        onResponderTerminationRequest={() => false}
        onResponderGrant={pick}
        onResponderMove={pick}
        onResponderRelease={release}
        onResponderTerminate={release}
        style={[styles.rail, { height: cell * letters.length }]}
        testID="index-rail"
      >
        {/* The letters never take the touch themselves, so the rail's own offsets stay in its coordinates. */}
        <View pointerEvents="none">
          {letters.map((entry) => (
            <View key={entry.letter} style={{ height: cell, justifyContent: 'center' }}>
              <Text
                variant="label"
                align="center"
                color={entry.letter === active ? 'accent' : 'muted'}
                style={[{ fontSize: 11, lineHeight: cell }, !entry.enabled && styles.dim]}
                testID={`rail-letter-${entry.letter}`}
              >
                {entry.letter}
              </Text>
            </View>
          ))}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: { ...StyleSheet.absoluteFill, flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end' },
  rail: { width: RAIL_WIDTH, justifyContent: 'center' },
  dim: { opacity: 0.35 },
  bubble: {
    position: 'absolute',
    left: '50%',
    top: '50%',
    marginLeft: -BUBBLE / 2,
    marginTop: -BUBBLE / 2,
    width: BUBBLE,
    height: BUBBLE,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
