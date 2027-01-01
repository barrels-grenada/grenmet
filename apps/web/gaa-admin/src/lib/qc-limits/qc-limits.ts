import "server-only";

import { qcFlaggedListSchema, qcLimitsListSchema } from "@barrelsgd/api-client";
import type { RegisterRead } from "@/lib/register-read";
import { readRegister } from "@/lib/register-read";

const what = "the value-check limits";

/** Limits and recently flagged values from FastAPI (key `eregister.qc_limits.read`). */
export async function loadQcLimits() {
  const [limits, flags] = await Promise.all([
    readRegister("/eregister/org/qc-limits", {
      parse: (body) => qcLimitsListSchema.parse(body).limits,
      query: {},
      what,
    }),
    readRegister("/eregister/org/qc-flags", {
      parse: (body) => qcFlaggedListSchema.parse(body).observations,
      query: { limit: "25" },
      what,
    }),
  ]);
  if (!limits.ok) return limits;
  if (!flags.ok) return flags;
  return {
    data: { flags: flags.data, limits: limits.data },
    ok: true,
  } satisfies RegisterRead<unknown>;
}
