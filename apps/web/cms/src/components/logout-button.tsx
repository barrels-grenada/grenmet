import type { User } from "../payload-types";

/** Payload draws this on the server and passes the signed-in person. */
export function LogoutButton({
  user,
}: {
  readonly user?: Pick<User, "fastapiUserId"> | null;
}) {
  const account = user?.fastapiUserId ?? "";
  return (
    <>
      <form action="/auth/logout" method="post">
        <input name="account" type="hidden" value={account} />
        <button type="submit">Sign out</button>
      </form>
      <form action="/auth/logout-all" method="post">
        <input name="account" type="hidden" value={account} />
        <button type="submit">Sign out everywhere</button>
      </form>
    </>
  );
}
