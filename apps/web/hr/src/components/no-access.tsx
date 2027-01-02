import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@barrelsgd/ui/components/ui/empty";
import { askToJoinUrl } from "@barrelsgd/ui/lib/ask-to-join";
import { env } from "@/env";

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
            Your Barrels HR access has not been set up, or it has ended. Ask to
            join, and your organisation&apos;s administrator decides. Joining
            alone does not open HR: an administrator also has to set you up as
            staff. Signing out can also end your other staff apps in this
            browser.
          </EmptyDescription>
        </EmptyHeader>
        <Button
          nativeButton={false}
          render={<a href={askToJoinUrl(env.AUTH_APP_URL, "hr")} />}
        >
          Ask to join
        </Button>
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
