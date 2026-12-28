import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@barrelsgd/ui/components/ui/empty";

/**
 * Shown when the person is signed in but has no HR organisation (no live
 * employment or role assignment). Not an error, so it does not report.
 */
export function NoAccess({
  account,
}: {
  /** The signed-in account's id: the sign-out is for this person only. */
  account: string;
}) {
  return (
    <section aria-labelledby="no-access-heading">
      <Empty>
        <EmptyHeader>
          <EmptyTitle id="no-access-heading">No HR access yet</EmptyTitle>
          <EmptyDescription>
            Your Barrels HR access has not been set up, or it has ended. Ask
            your organisation&apos;s HR administrator to give you access, then
            sign in again. Signing out can also end your other staff apps in
            this browser.
          </EmptyDescription>
        </EmptyHeader>
        <form action="/auth/logout" method="post">
          <input name="account" type="hidden" value={account} />
          <Button type="submit" variant="outline">
            Sign out on this browser
          </Button>
        </form>
      </Empty>
    </section>
  );
}
