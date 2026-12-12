import type { Metadata } from "next";
import { AuthHeading, AuthShell } from "@/components/auth-shell";
import { StepUpForm } from "./step-up-form";

// The request id arrives in the link's #fragment, which browsers never send to a
// server or in a Referer header; the form reads it in the browser.
export const metadata: Metadata = {
  referrer: "no-referrer",
  title: "Approve with your passkey — Barrels",
};

export default function StepUpPage() {
  return (
    <AuthShell>
      <AuthHeading title="Approve with your passkey">
        Confirm an admin change you just asked for.
      </AuthHeading>
      <StepUpForm />
    </AuthShell>
  );
}
