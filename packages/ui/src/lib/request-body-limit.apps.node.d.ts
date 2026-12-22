// Types for the few Node calls in request-body-limit.apps.test.ts; this
// package does not depend on @types/node.
declare module "node:fs" {
  export function existsSync(path: string): boolean;
  export function readdirSync(path: string): string[];
  export function readFileSync(path: string, encoding: "utf8"): string;
}

declare module "node:path" {
  export function join(...parts: string[]): string;
  export function resolve(...parts: string[]): string;
}

interface ImportMeta {
  readonly dirname: string;
}
