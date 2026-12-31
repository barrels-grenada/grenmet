import { AccountChanged } from "@/components/account-changed/account-changed";
import { PerAccount } from "@/components/account-changed/per-account";
import { GmsAdminShell } from "@/components/layout/gms-admin-shell";
import { admitStaff } from "@/lib/admit-staff";

/** The signed-in staff portal: the shared gate, then the admin shell. */
export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return admitStaff(
    ({ avatar, menuRights, switchedOn, user }) => (
      // Around the shell too: its bell holds messages of the person before.
      <PerAccount>
        <GmsAdminShell
          menuRights={menuRights}
          switchedOn={switchedOn}
          user={{
            avatar,
            email: user.email,
            id: user.id,
            name: user.full_name ?? user.email,
          }}
        >
          {children}
          <AccountChanged />
        </GmsAdminShell>
      </PerAccount>
    ),
    { withMenuRights: true }
  );
}
