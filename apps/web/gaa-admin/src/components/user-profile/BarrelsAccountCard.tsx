import type { UserProfilePublic } from "@barrelsgd/api-client";

/** What the Barrels account holds: shown here once, changed there. */
export function BarrelsAccountCard({
  accountHref,
  identity,
}: {
  accountHref?: string;
  identity: UserProfilePublic["identity"];
}) {
  return (
    <section
      aria-labelledby="barrels-account-heading"
      className="border-border space-y-4 rounded-xl border p-5 lg:p-6"
    >
      <h2 className="text-lg font-semibold" id="barrels-account-heading">
        From your Barrels account
      </h2>
      <dl className="grid gap-4 sm:grid-cols-2">
        <div>
          <dt className="text-muted-foreground text-xs">Email</dt>
          <dd className="mt-1 text-sm break-all">{identity.email}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground text-xs">Phone</dt>
          <dd className="mt-1 text-sm">{identity.phone || "Not set"}</dd>
        </div>
      </dl>
      <p className="text-muted-foreground text-sm">
        Your first and last name, photo, email and phone number belong to your
        Barrels account.
      </p>
      {accountHref ? (
        <a className="text-sm font-medium underline" href={accountHref}>
          Change in your Barrels account
        </a>
      ) : null}
    </section>
  );
}
