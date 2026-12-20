import type {
  CaptureHint,
  DeferredErrorMonitor,
  ErrorMonitorSdk,
} from "./deferred-error-monitor";
import { createDeferredErrorMonitor } from "./deferred-error-monitor";
import { onPublicEnv, readPublicEnv } from "./public-env";
import { createReportError } from "./report-error";

/**
 * The app-side wiring of late-loaded browser error monitoring, shared by the
 * web apps (#2745). It is the same in every app: wait for `/runtime-env.js`,
 * stay off without a DSN, and hand browser code the three functions it calls.
 *
 * This module deliberately does not import Sentry (shared packages never do).
 * Each app passes, from its own `src/lib/client-error-monitor.ts`:
 *
 * - `load`: the app's one dynamic import of its `sentry-browser-sdk.ts`;
 * - `init`: the call to the SDK's `init` with that app's own options, so the
 *   options stay in the app, where the privacy guardrails read them.
 */

/** The slice of the browser SDK the wiring calls. */
export interface ClientErrorSdk extends ErrorMonitorSdk {
  captureRouterTransitionStart: (
    href: string,
    navigationType: string
  ) => unknown;
}

export interface ClientErrorMonitorOptions<Sdk extends ClientErrorSdk> {
  /** Initialise the SDK with the app's options. Runs once, after `load`. */
  init: (sdk: Sdk) => void;
  /** The app's dynamic import of the SDK; it must stay a dynamic import. */
  load: () => Promise<Sdk>;
}

export interface ClientErrorMonitor<Sdk extends ClientErrorSdk> {
  /** `captureException` for browser code: sent now, or once the SDK has loaded. */
  captureClientException: (error: unknown, hint?: CaptureHint) => void;
  /** Next.js `onRouterTransitionStart` hook; a no-op until the SDK has loaded. */
  captureClientRouterTransitionStart: (
    href: string,
    navigationType: string
  ) => void;
  /** The monitor itself; `instrumentation-client.ts` calls its `start`. */
  clientErrorMonitor: DeferredErrorMonitor<Sdk>;
  /**
   * `reportError` for browser code: the same rule as the server's
   * `@/lib/report-error` (an expected 4xx is not reported, and `area` is the
   * only context sent), delivered through the monitor.
   */
  reportClientError: (error: unknown, area: string) => void;
}

export function createClientErrorMonitor<Sdk extends ClientErrorSdk>(
  options: ClientErrorMonitorOptions<Sdk>
): ClientErrorMonitor<Sdk> {
  const clientErrorMonitor = createDeferredErrorMonitor<Sdk>({
    load: options.load,
    // Waits for /runtime-env.js: instrumentation-client runs before it.
    ready: onPublicEnv,
    enabled: () => Boolean(readPublicEnv("NEXT_PUBLIC_SENTRY_DSN")),
    init: options.init,
  });
  const captureClientException = (error: unknown, hint?: CaptureHint): void =>
    clientErrorMonitor.captureException(error, hint);
  return {
    captureClientException,
    captureClientRouterTransitionStart: (href, navigationType) => {
      clientErrorMonitor
        .loaded()
        ?.captureRouterTransitionStart(href, navigationType);
    },
    clientErrorMonitor,
    reportClientError: createReportError(captureClientException),
  };
}
