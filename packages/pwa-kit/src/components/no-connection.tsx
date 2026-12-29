"use client";

import type { ReactNode } from "react";
import { useBackOnline, useOnline } from "../lib/use-online";

/**
 * The whole screen when it has nothing true to show because there is no connection.
 * It says so and shows nothing read earlier. It asks again by itself when the
 * network is back.
 */
export function NoConnection({
  app,
  kept = false,
  onRetry,
}: {
  readonly app: string;
  /** Something not finished is kept on this phone (`lib/draft.ts`). */
  readonly kept?: boolean;
  readonly onRetry: () => unknown;
}) {
  const online = useOnline();
  useBackOnline(onRetry);
  return (
    <section className="flex flex-col gap-5 py-6">
      <svg
        aria-hidden="true"
        className="text-pwa-muted size-14"
        fill="none"
        stroke="currentColor"
        strokeLinecap="round"
        strokeWidth="1.75"
        viewBox="0 0 24 24"
      >
        <path d="M3 3l18 18M8.5 16.4a5 5 0 0 1 7 0M5 12.9a10 10 0 0 1 5.2-2.8M19 12.9a10 10 0 0 0-3.6-2.3M2 9.4a15 15 0 0 1 4.3-2.8M22 9.4a15 15 0 0 0-11.4-4.3M12 20h.01" />
      </svg>
      <div className="flex flex-col gap-2" role="alert">
        <h2 className="text-2xl font-semibold tracking-tight">
          {online ? "No answer from Barrels" : "No connection"}
        </h2>
        <p className="text-lg">
          {online
            ? `Your phone is connected, but ${app} gets no answer. It may be a weak signal.`
            : `${app} needs the internet. Until it is back, nothing older is shown here.`}
        </p>
        {kept ? (
          <p className="text-lg">
            What you had not finished is kept on this phone. It is there again
            once {app} is connected.
          </p>
        ) : null}
      </div>
      <button
        className="bg-pwa-accent text-pwa-on-accent min-h-14 rounded-xl px-5 text-lg font-semibold"
        onClick={() => void onRetry()}
        type="button"
      >
        Try again
      </button>
      {online ? null : (
        <p className="text-pwa-muted text-base">
          It also tries by itself when the internet is back.
        </p>
      )}
    </section>
  );
}

/** Above a screen that was read before the internet went. It stays in sight on a long list. */
export function OfflineNotice({
  children = "What you see may be out of date. What you type stays here.",
}: {
  readonly children?: ReactNode;
}) {
  const online = useOnline();
  return online ? null : (
    <p
      className="bg-pwa-surface text-pwa-bad sticky top-[max(0.5rem,env(safe-area-inset-top))] z-10 rounded-xl p-4 text-lg font-semibold"
      role="alert"
    >
      No connection. {children}
    </p>
  );
}
