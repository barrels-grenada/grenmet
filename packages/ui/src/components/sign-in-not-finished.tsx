import { Button } from "@barrelsgd/ui/components/ui/button";
import type { ReactNode } from "react";

/**
 * The one page an app shows when the hand-off from the sign-in site failed (ADR-0017).
 * It never starts again by itself, because that would loop. The host draws `main` and
 * its skip link; `help` says who the app is for, and `children` holds what a person can
 * do without signing in.
 */
export function SignInNotFinished({
  app,
  children,
  help,
  retryHref,
}: {
  /** The app's own name as people know it, never "Barrels X" (ADR-0087). */
  readonly app: string;
  readonly children?: ReactNode;
  readonly help?: string;
  readonly retryHref: string;
}) {
  return (
    <div className="mx-auto flex w-full max-w-sm flex-col gap-6">
      <div className="space-y-2">
        <p className="text-muted-foreground text-sm font-medium">{app}</p>
        <h1 className="text-foreground text-2xl font-semibold text-balance">
          Sign-in did not finish
        </h1>
        <p className="text-muted-foreground text-pretty" role="alert">
          The sign-in link expired or was refused. Nothing was changed. Try
          again.
        </p>
        {help ? (
          <p className="text-muted-foreground text-sm text-pretty">{help}</p>
        ) : null}
      </div>
      <Button
        className="w-full"
        nativeButton={false}
        render={<a href={retryHref}>Try again</a>}
        size="touch"
      />
      {children}
    </div>
  );
}
