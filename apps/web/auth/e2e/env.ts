const DECIMAL_PORT = /^[1-9][0-9]{0,4}$/u;

function loopbackPort(
  name: string,
  value: string | undefined,
  fallback: number
) {
  if (value === undefined) return fallback;
  if (!DECIMAL_PORT.test(value) || Number(value) > 65_535) {
    throw new Error(`${name} must be a decimal port from 1 to 65535`);
  }
  return Number(value);
}

export function resolveJourneyOrigins(env: NodeJS.ProcessEnv) {
  const authPort = loopbackPort("E2E_AUTH_PORT", env.E2E_AUTH_PORT, 3000);
  const accountPort = loopbackPort(
    "E2E_ACCOUNT_PORT",
    env.E2E_ACCOUNT_PORT,
    3018
  );
  if (authPort === accountPort) {
    throw new Error("E2E_AUTH_PORT and E2E_ACCOUNT_PORT must be different");
  }
  return {
    authPort,
    accountPort,
    authOrigin: new URL(`http://localhost:${authPort}`).origin,
    accountOrigin: new URL(`http://localhost:${accountPort}`).origin,
    isolated:
      env.E2E_AUTH_PORT !== undefined || env.E2E_ACCOUNT_PORT !== undefined,
  };
}

export const authJourney = resolveJourneyOrigins(process.env);
