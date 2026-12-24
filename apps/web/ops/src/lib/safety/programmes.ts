/**
 * The programmes of the case engine (ADR-0069). Each has its own address part,
 * entitlement and keys. FastAPI answers 404 for one that is not built, so only
 * the built ones are asked for: set `built` when the API opens the next one.
 */
export interface Programme {
  built: boolean;
  name: string;
  path: string;
}

export const PROGRAMMES: readonly Programme[] = [
  { built: true, name: "Safety", path: "safety" },
  { built: false, name: "Security", path: "aviation-security" },
  {
    built: false,
    name: "Occupational health and safety",
    path: "occupational-health",
  },
  { built: false, name: "Environment", path: "environmental-management" },
];

export function builtProgrammes(): readonly Programme[] {
  return PROGRAMMES.filter((p) => p.built);
}

export function programmeAt(path: string): Programme | undefined {
  return builtProgrammes().find((p) => p.path === path);
}
