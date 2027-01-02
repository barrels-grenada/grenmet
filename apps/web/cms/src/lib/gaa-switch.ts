import { createClient, featureEvaluatePublic } from "@barrelsgd/api-client";
import { getEnv } from "../env";

const KEY = "cms-gaa-news";

export async function gaaNewsOpen() {
  try {
    const { flags } = await featureEvaluatePublic({
      client: createClient({
        baseURL: getEnv().AUTH_API_URL,
        options: { cache: "no-store" },
      }),
      query: { keys: KEY },
      signal: AbortSignal.timeout(10_000),
    }).unwrap();
    return flags[KEY] === true;
  } catch (error) {
    const { reportError } = await import("./report-error");
    reportError(error, "cms-gaa-switch");
    return false;
  }
}
