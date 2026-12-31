import type { Metadata } from "next";
import { AuthShell } from "@/components/auth-shell";
import { RestoreForm } from "./restore-form";

export const metadata: Metadata = {
  title: "Restore your account — Barrels",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * The way back for a person who deleted their account (#5140): the emails about it and
 * a refused sign-in link here. Public, and the same for everyone who opens it.
 */
export default function RestorePage() {
  return (
    <AuthShell columns>
      <RestoreForm />
    </AuthShell>
  );
}
