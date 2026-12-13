/**
 * Main-window Nomad viewer actions for the pop-out. History and URL chrome live in
 * NomadNetworkPanel; the satellite window commands these through the bridge.
 */
export interface NomadSatelliteActions {
  navigateHistory: (delta: -1 | 1) => void;
  clearCaches: () => void;
  submitUrl: (url: string) => void;
  toggleFavorite: () => void;
  toggleIdentify: () => void;
  /** Open a favourite or announce at its default page, including history. */
  openNode: (hash: string) => void;
}

let actions: NomadSatelliteActions | null = null;

export function registerNomadSatelliteActions(next: NomadSatelliteActions): () => void {
  actions = next;
  return () => {
    if (actions === next) actions = null;
  };
}

export function getNomadSatelliteActions(): NomadSatelliteActions | null {
  return actions;
}
