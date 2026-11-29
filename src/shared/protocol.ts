import type { Action, RunState, Slot } from './run';
import type { SaveSummary } from './save';

export type ClientMsg =
  | { t: 'join'; room: string; name: string; playerId: string; cached?: RunState }
  | { t: 'save'; save: SaveSummary }
  | { t: 'action'; action: Action }
  | { t: 'signal'; to: Slot; data: unknown };

export type ServerMsg =
  | { t: 'state'; run: RunState; you?: Slot }
  | { t: 'peer'; slot: Slot; joined: boolean }
  | { t: 'signal'; from: Slot; data: unknown }
  | { t: 'error'; text: string };
