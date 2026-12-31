const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];

/**
 * Turns the navigation arrow the way the waves go: a swell from the east points
 * west. The drawn arrow itself points to the north-east. Undefined for words
 * that are not one compass point.
 */
export function swellArrow(from: string): { rotate: string } | undefined {
  const point = COMPASS.indexOf(from.trim().toUpperCase());
  if (point < 0) return undefined;
  return { rotate: `${(point * 45 + 135) % 360}deg` };
}
