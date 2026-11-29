import type { Action, RunState, Slot } from './run';
import type { SaveSummary } from './save';
import type { LiveSnapshot } from './live';

export type ClientMsg =
  | { t: 'join'; room: string; name: string; playerId: string; cached?: RunState }
  | { t: 'save'; save: SaveSummary }
  | { t: 'live'; live: LiveSnapshot }
  | { t: 'frame'; data: string }
  | { t: 'rom'; hash: string; name: string }
  | { t: 'action'; action: Action }
  | { t: 'signal'; to: Slot; data: unknown };

export type ServerMsg =
  | { t: 'state'; run: RunState; you?: Slot }
  | { t: 'peer'; slot: Slot; joined: boolean }
  | { t: 'signal'; from: Slot; data: unknown }
  | { t: 'frame'; data: string }
  | { t: 'error'; text: string };
