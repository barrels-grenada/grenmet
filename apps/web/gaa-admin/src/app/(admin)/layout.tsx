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
      <GmsAdminShell
        menuRights={menuRights}
        switchedOn={switchedOn}
        user={{
          avatar,
          email: user.email,
          name: user.full_name ?? user.email,
        }}
      >
        {children}
      </GmsAdminShell>
    ),
    { withMenuRights: true }
  );
}
