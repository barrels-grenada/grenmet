/** A signal that aborts after `ms` (older TV browsers lack `AbortSignal.timeout`), and a way to stop its timer. */
export function timeoutSignal(ms: number): {
  clear: () => void;
  signal: AbortSignal;
} {
  if (typeof AbortSignal.timeout === "function") {
    return { clear: () => undefined, signal: AbortSignal.timeout(ms) };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  return { clear: () => clearTimeout(timer), signal: controller.signal };
}
