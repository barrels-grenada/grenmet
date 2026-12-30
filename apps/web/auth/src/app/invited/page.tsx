import type { Metadata } from "next";
import { AuthShell } from "@/components/auth-shell";
import { Invited } from "./invited";

export const metadata: Metadata = {
  referrer: "no-referrer",
  robots: { follow: false, index: false },
  title: "Your invitation",
};

/** The first page of a new member of staff (docs/web/auth-reference.md, Staff invitation). */
export default function InvitedPage() {
  return (
    <AuthShell columns>
      <Invited />
    </AuthShell>
  );
}
