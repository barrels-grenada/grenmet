import "../../../page-transitions.css";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import { stopReminderAction } from "./actions";

// A token page is never prerendered or cached (not in the R2 incremental cache
// on Workers either): the token is in the address.
export const dynamic = "force-dynamic";

// The page a reminder to book again links to (#2075). Opening it changes nothing;
// the button does, so mail scanners that follow links cannot unsubscribe anyone.
export const metadata: Metadata = {
  title: "Stop reminders",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function StopReminderPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { token } = await params;
  const { result } = await searchParams;
  return (
    <main className="mx-auto max-w-xl space-y-4 p-6" id="main-content">
      <h1 className="text-2xl font-semibold">Reminders to book again</h1>
      <StopOutcome result={result} token={token} />
    </main>
  );
}

function StopOutcome({
  result,
  token,
}: {
  result: string | string[] | undefined;
  token: string;
}) {
  if (result === "stopped") {
    return (
      <p role="status">
        Done. You will not get reminders to book again from this business. Your
        bookings are not affected.
      </p>
    );
  }
  if (result === "gone") {
    return (
      <p role="alert">
        This link has expired or is not valid, so nothing was changed. Contact
        the business if you keep getting reminders.
      </p>
    );
  }
  return (
    <form action={stopReminderAction.bind(null, token)} className="space-y-4">
      <p>
        You asked this business to remind you to book again. Stop these
        reminders? Your bookings are not affected.
      </p>
      <Button className="min-h-11" type="submit">
        Stop the reminders
      </Button>
    </form>
  );
}
