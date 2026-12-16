/**
 * Whether the app can reach the server right now. It is offline when the OS says so or when a request got no answer at
 * all, and it recovers when the OS reports a network again or the health check answers. A 4xx or 5xx is still an answer.
 */
import { addNetworkStateListener, getNetworkStateAsync } from 'expo-network';
import { onlineManager } from '@tanstack/react-query';
import { create } from 'zustand';

const PROBE_MS = 5_000;

interface ConnectivityState {
  offline: boolean;
  set: (offline: boolean) => void;
}

export const useConnectivity = create<ConnectivityState>((set) => ({
  offline: false,
  set: (offline) => {
    set({ offline });
  },
}));

export const isOffline = (): boolean => useConnectivity.getState().offline;

let probe: ReturnType<typeof setTimeout> | null = null;
let probeUrl: (() => string | null) | null = null;

function setOffline(offline: boolean): void {
  if (useConnectivity.getState().offline === offline) return;
  useConnectivity.getState().set(offline);
  onlineManager.setOnline(!offline);
  if (offline) scheduleProbe();
}

/** Reports how a request went: `reached` is false only when no answer came. */
export function noteNetworkResult(reached: boolean): void {
  setOffline(!reached);
}

function scheduleProbe(): void {
  if (probe !== null) return;
  probe = setTimeout(() => {
    probe = null;
    const base = probeUrl?.();
    if (!base) return;
    fetch(`${base}/healthz`, { credentials: 'omit', cache: 'no-store' }).then(
      () => {
        setOffline(false);
      },
      () => {
        scheduleProbe();
      },
    );
  }, PROBE_MS);
}

/** Starts following the OS network state. `serverUrl` says where the health check goes. Returns a stop function. */
export function startConnectivity(serverUrl: () => string | null): () => void {
  probeUrl = serverUrl;
  void getNetworkStateAsync().then((state) => {
    if (state.isConnected === false) setOffline(true);
  });
  const subscription = addNetworkStateListener((state) => {
    if (state.isConnected === false) setOffline(true);
    else if (useConnectivity.getState().offline) scheduleProbe();
  });
  return () => {
    subscription.remove();
    if (probe !== null) clearTimeout(probe);
    probe = null;
  };
}
