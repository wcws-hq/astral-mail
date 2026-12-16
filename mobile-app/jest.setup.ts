/** Global test setup: native modules that have no JavaScript implementation are replaced by in-memory fakes. */

jest.mock('expo-sqlite/kv-store', () => {
  const store = new Map<string, string>();
  const api = {
    getItemSync: (key: string) => store.get(key) ?? null,
    setItemSync: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItemSync: (key: string) => {
      store.delete(key);
    },
    clearSync: () => {
      store.clear();
    },
    getItem: (key: string) => Promise.resolve(store.get(key) ?? null),
    setItem: (key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    },
    removeItem: (key: string) => {
      store.delete(key);
      return Promise.resolve();
    },
  };
  return { __esModule: true, default: api };
});

jest.mock('expo-secure-store', () => {
  const store = new Map<string, string>();
  return {
    AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY: 1,
    WHEN_PASSCODE_SET_THIS_DEVICE_ONLY: 3,
    canUseBiometricAuthentication: () => true,
    getItemAsync: (key: string) => Promise.resolve(store.get(key) ?? null),
    setItemAsync: (key: string, value: string) => {
      store.set(key, value);
      return Promise.resolve();
    },
    deleteItemAsync: (key: string) => {
      store.delete(key);
      return Promise.resolve();
    },
  };
});

jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  hasHardwareAsync: () => Promise.resolve(true),
  isEnrolledAsync: () => Promise.resolve(true),
  getEnrolledLevelAsync: () => Promise.resolve(3),
  authenticateAsync: () => Promise.resolve({ success: true }),
}));

jest.mock('expo-crypto', () => ({
  getRandomBytes: (length: number) => Uint8Array.from({ length }, (_, index) => (index * 31 + 7) & 255),
}));

jest.mock('expo-network', () => ({
  addNetworkStateListener: () => ({ remove: () => undefined }),
  getNetworkStateAsync: () => Promise.resolve({ isConnected: true }),
}));

jest.mock('react-native-passkey', () => ({
  Passkey: { isSupported: () => true, get: jest.fn(), create: jest.fn() },
}));
