/** Types for the parts of the saved progress that are tested. */
export interface Progress {
  done: Record<string, number>;
  m: Record<string, { l: number; due: number; seen: number }>;
  points: number;
  q: Record<string, number>;
}
export const state: Progress;
export function restore(saved: unknown): Progress;
export function record(objective: string, firstTry: boolean): void;
