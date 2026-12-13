/** True when `wrangler.jsonc` marks this runtime as a Worker (`BARRELS_RUNTIME=workers`). */
export function hasWorkersRuntimeFlag(): boolean {
  return process.env.BARRELS_RUNTIME === "workers";
}
