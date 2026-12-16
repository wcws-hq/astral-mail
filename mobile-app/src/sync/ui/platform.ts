import { Platform } from 'react-native';
import type { DevicePlatform } from '../devices-api';

/** The two kinds of phone the server knows. Read when used, so a test can change `Platform.OS`. */
export function phonePlatform(): DevicePlatform {
  return Platform.OS === 'ios' ? 'ios' : 'android';
}
