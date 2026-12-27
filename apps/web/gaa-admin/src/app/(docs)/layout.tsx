import type { Metadata } from "next";
import { PerAccount } from "@/components/account-changed/per-account";
import { DocsShell } from "@/components/docs/docs-shell";
import { admitStaff } from "@/lib/admit-staff";
import { docsCollections } from "@/lib/docs/chapters";
import { docsSearchIndex } from "@/lib/docs/search-index";

const AREA = "Met Office Resource Centre";

export const metadata: Metadata = {
  title: { default: AREA, template: `%s | ${AREA}` },
};

/** Staff documentation: the same staff gate as the portal, its own frame. */
export default function DocsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // The page list and the search text are handed to the browser only here,
  // behind the gate. They must never be imported by a client component: that
  // would put them in a script anyone can download.
  return admitStaff(() => (
    <DocsShell collections={docsCollections()} searchIndex={docsSearchIndex()}>
      <PerAccount>{children}</PerAccount>
    </DocsShell>
  ));
}
