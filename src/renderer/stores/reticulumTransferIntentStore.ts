import { create } from 'zustand';

/** Direction of a peer-initiated Reticulum transfer hand-off (`rncp` send / fetch). */
export type ReticulumTransferMode = 'send' | 'fetch';

export interface ReticulumTransferRequest {
  mode: ReticulumTransferMode;
  /** Reticulum identity that owns the saved-address book and chat history. */
  identityId: string | null;
  /** LXMF peer hash the context menu was opened for. */
  lxmfPeerHash: string;
  /** `rncp` destination hash when one could be resolved; empty string otherwise. */
  destinationHash: string;
  /** Display label for toasts/headers. */
  label: string;
  /** Monotonic id so repeating the same request re-applies the prefill. */
  nonce: number;
}

interface ReticulumTransferIntentState {
  request: ReticulumTransferRequest | null;
  requestTransfer: (request: Omit<ReticulumTransferRequest, 'nonce'>) => void;
  /** Clear only when `nonce` still matches (a newer request must not be dropped). */
  clear: (nonce: number) => void;
}

/** App registers a navigator once; context menus publish intents through the store. */
export type ReticulumTransferNavigator = (request: ReticulumTransferRequest) => void;

let nextNonce = 0;
let navigatorFn: ReticulumTransferNavigator | null = null;

export function registerReticulumTransferNavigator(fn: ReticulumTransferNavigator): () => void {
  navigatorFn = fn;
  return () => {
    if (navigatorFn === fn) navigatorFn = null;
  };
}

/**
 * Cross-panel hand-off: a peer name context menu asks App to open Remote → Transfer with the
 * destination prefilled. Kept out of component props so Friends / Nodes / Chat can publish it.
 */
export const useReticulumTransferIntentStore = create<ReticulumTransferIntentState>()(
  (set, get) => ({
    request: null,
    requestTransfer: (request) => {
      nextNonce += 1;
      const next: ReticulumTransferRequest = { ...request, nonce: nextNonce };
      set({ request: next });
      navigatorFn?.(next);
    },
    clear: (nonce) => {
      if (get().request?.nonce === nonce) set({ request: null });
    },
  }),
);

/** @internal Test helper. */
export function resetReticulumTransferIntentForTests(): void {
  nextNonce = 0;
  navigatorFn = null;
  useReticulumTransferIntentStore.setState({ request: null });
}
