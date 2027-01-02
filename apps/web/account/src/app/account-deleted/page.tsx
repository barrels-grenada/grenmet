import type { Metadata } from "next";
import { connection } from "next/server";
import { authPageUrl } from "@/lib/auth-links";

export const metadata: Metadata = { title: "Account deleted" };

/** The Barrels company site: where the person goes once the account is gone. */
const BARRELS_HOME = "https://barrels.gd";

const LINK_CLASS =
  "text-foreground inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline";

const FINAL_DATE = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  hour: "numeric",
  hour12: true,
  minute: "2-digit",
  month: "long",
  timeZone: "America/Grenada",
  year: "numeric",
});

/** The final date in `?until=`, in words; null when it is missing or not a date. */
function finalDate(value: string | string[] | undefined): string | null {
  if (typeof value !== "string") return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : FINAL_DATE.format(date);
}

/**
 * Where "Delete my account" lands (#2272). Public (`proxy.ts`): every session is gone
 * by now, so this page reads nothing and needs no session. With a final date the
 * account is closed and can still be restored (#5140); without one it is gone.
 */
export default async function AccountDeletedPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const until = finalDate((await searchParams).until);
  return (
    <main
      className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 px-4 py-12"
      id="main-content"
    >
      <h1 className="text-2xl font-semibold tracking-tight">
        {until ? "Your account is closed" : "Your account is deleted"}
      </h1>
      {until ? (
        <>
          <p className="text-muted-foreground">
            You have been signed out on every device. You can restore your
            account or download your data until{" "}
            <strong className="text-foreground">{until}</strong>, Grenada time.
            After that your details are deleted for good.
          </p>
          <p className="text-muted-foreground">
            We sent the date and the way back to your email address too.
          </p>
          <a className={LINK_CLASS} href={authPageUrl("/restore")}>
            Restore my account or download my data
          </a>
        </>
      ) : (
        <p className="text-muted-foreground">
          You have been signed out on every device. A last email to your old
          address confirms it.
        </p>
      )}
      <a className={LINK_CLASS} href={BARRELS_HOME}>
        Go to Barrels
      </a>
    </main>
  );
}
