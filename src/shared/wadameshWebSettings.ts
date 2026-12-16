/** WADAMESH web-console `/term` Settings protocol (`@cfg`) shared types. */

export type WadameshWebSettingsAuthStatus = 'ok' | 'waiting' | 'denied' | 'error';

export interface WadameshWebSettingsAuthResult {
  ok: boolean;
  status: WadameshWebSettingsAuthStatus;
  url?: string;
  error?: string;
}

export interface WadameshWebSettingsCategory {
  id: number | string;
  l: string;
  e?: string;
  v?: string;
}

export interface WadameshWebSettingsGroup {
  t: string;
  c: WadameshWebSettingsCategory[];
}

export interface WadameshWebSettingsCats {
  dev: string;
  g: WadameshWebSettingsGroup[];
}

export type WadameshWebSettingsItemKind =
  | 'card'
  | 'switch'
  | 'choice'
  | 'drop'
  | 'slider'
  | 'field'
  | 'step'
  | 'swatch'
  | 'action'
  | 'button'
  | 'info'
  | 'note'
  | 'tile'
  | 'dot';

export interface WadameshWebSettingsItem {
  i: number;
  k: WadameshWebSettingsItemKind;
  t?: string;
  h?: string;
  v?: number | string;
  d?: number;
  o?: string | string[];
  bw?: number[];
  en?: number[];
  mn?: number;
  mx?: number;
  s?: string;
  lo?: string;
  hi?: string;
  pw?: number;
  set?: number;
  ml?: number;
  ph?: string;
  num?: number;
  m?: string;
  p?: string;
  c?: string | string[];
  kd?: number;
  ch?: number;
  sv?: number;
  g?: number;
  on?: number;
  tn?: number;
}

export interface WadameshWebSettingsViewInfo {
  ti: string;
  p: string;
  n: number;
  more?: number;
}

export interface WadameshWebSettingsView {
  view: WadameshWebSettingsViewInfo;
  items: WadameshWebSettingsItem[];
}

export const WADAMESH_WEB_SETTINGS_VALUE_MAX_LENGTH = 220;

export type WadameshWebSettingsRunResponse =
  | { kind: 'view'; view: WadameshWebSettingsViewInfo; items: WadameshWebSettingsItem[] }
  | { kind: 'confirm'; message: string; applied: boolean }
  | { kind: 'ask'; message: string; granted: boolean; applied: boolean }
  | {
      kind: 'done';
      alert?: string;
      partial?: boolean;
      closed?: boolean;
      opened?: boolean;
    }
  | { kind: 'err'; message: string };

export interface WadameshWebSettingsChange {
  index: number;
  value: string;
}

export type WadameshWebSettingsRequest =
  | { op: 'cats' }
  | { op: 'view'; catId: number; path: string }
  | { op: 'clr' }
  | { op: 'close' }
  | {
      op: 'run';
      catId: number;
      path: string;
      index: number;
      itemCount: number;
      confirm: boolean;
      changes: WadameshWebSettingsChange[];
    };

export type WadameshWebSettingsResponse =
  | { ok: true; kind: 'cats'; data: WadameshWebSettingsCats }
  | { ok: true; kind: 'view'; data: WadameshWebSettingsView }
  | { ok: true; kind: 'clr' }
  | { ok: true; kind: 'close' }
  | { ok: true; kind: 'run'; data: WadameshWebSettingsRunResponse }
  | { ok: false; error: string; sessionLost?: boolean; stalePage?: boolean };
