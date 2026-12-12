import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Metadata } from "next";
import { leaveWaitlistAction } from "./actions";

// A token page is never prerendered or cached (not in the R2 incremental cache
// on Workers either): the token is in the address.
export const dynamic = "force-dynamic";

// The page a waitlist mail's "Leave the waitlist" link opens (#2161). Opening it
// changes nothing; the button does. No-index and no referrer, because the token is
// in the address.
export const metadata: Metadata = {
  title: "Leave the waitlist",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function LeaveWaitlistPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  return (
    <main className="mx-auto max-w-xl space-y-4 p-6" id="main-content">
      <h1 className="text-2xl font-semibold">Leave the waitlist?</h1>
      <form
        action={leaveWaitlistAction.bind(null, token)}
        className="space-y-4"
      >
        <p>
          You asked to be told when a time opens with this business. Leave the
          waitlist so you are no longer emailed about it. Your bookings are not
          affected.
        </p>
        <Button className="min-h-11" type="submit">
          Leave the waitlist
        </Button>
      </form>
    </main>
  );
}
