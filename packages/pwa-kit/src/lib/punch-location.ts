/**
 * One location read at the moment of a punch (ADR-0079: never tracked in the
 * background). Resolves to the accuracy in metres, or null when the phone
 * gives no fix, the person says no, or it takes too long. A punch never waits
 * on location for more than `timeoutMs`.
 */
export function readPunchAccuracy(timeoutMs = 8000): Promise<number | null> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => resolve(null), timeoutMs);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        clearTimeout(timer);
        resolve(position.coords.accuracy);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 }
    );
  });
}
