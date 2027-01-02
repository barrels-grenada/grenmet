/** Types for the parts of the repair marking that are tested. */
export interface Fault {
  cell: string;
  copy?: boolean;
}
export const BROKEN: Record<string, string>;
export const FIXED: Record<string, string>;
export const FAULTS: Fault[];
export function verify(cells: Record<string, string>, fault: Fault): string;
