import { HeaderAccount } from "@barrelsgd/ui/components/header-account";
import { SharedHeader } from "@barrelsgd/ui/components/shared-header";
import { MAIN_CONTENT_ID } from "@barrelsgd/ui/components/ui/skip-link";
import { cn } from "@barrelsgd/ui/lib/utils";
import type { ReactNode } from "react";
import { env, signInUrl } from "@/env";

/**
 * Header, page column and footer of every page. This site is static, so the
 * header's corner asks the sign-in site who is here and shows Sign in until it
 * knows.
 */
export function LearnShell({
  children,
  className,
  note,
  returnPath = "/",
}: {
  children: ReactNode;
  /** Colours for a client's course (MYROTE); the header stays Barrels. */
  className?: string;
  /** What the footer says about where this page's words come from. */
  note?: ReactNode;
  returnPath?: string;
}) {
  return (
    <>
      <SharedHeader
        account={
          <HeaderAccount
            accountUrl={env.ACCOUNT_APP_URL}
            authUrl={env.AUTH_APP_URL}
            signInHref={signInUrl(env, returnPath)}
          />
        }
        brand={{ appName: "Learn", kind: "app" }}
        className="border-border border-b"
      />
      <div
        className={cn(
          "bg-background text-foreground flex flex-1 flex-col",
          className
        )}
      >
        <main
          className="ui-column flex-1 py-8 outline-none sm:py-12"
          id={MAIN_CONTENT_ID}
          tabIndex={-1}
        >
          {children}
        </main>
        <footer className="border-border border-t">
          <div className="ui-column text-muted-foreground grid gap-2 py-8 text-sm">
            {note}
            <p>
              Learn is free and open to everyone. Your progress stays in this
              browser and is not sent to Barrels.
            </p>
          </div>
        </footer>
      </div>
    </>
  );
}

/** Said on every page of the two exam-subject courses. */
export function ExamNote() {
  return (
    <p>
      The lessons and questions here are our own. They are not past-paper
      questions. CSEC is an examination of the Caribbean Examinations Council
      (CXC), which has not reviewed or endorsed this site.
    </p>
  );
}
