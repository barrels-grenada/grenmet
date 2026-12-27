import type { User } from "../payload-types";

/** Payload draws this on the server and passes the signed-in person. */
export function LogoutButton({
  user,
}: {
  readonly user?: Pick<User, "fastapiUserId"> | null;
}) {
  return (
    <>
      <form action="/auth/logout" method="post">
        <button type="submit">Sign out</button>
      </form>
      <form action="/auth/logout-all" method="post">
        <input name="account" type="hidden" value={user?.fastapiUserId ?? ""} />
        <button type="submit">Sign out of all apps</button>
      </form>
    </>
  );
}
