import { Suspense } from "react";
import { SubscribeStatusView } from "@/components/subscribe-status-view";

// A one-off result page for a person's email link: never indexed.
export const metadata = {
  title: "Newsletter subscription",
  robots: { index: false, follow: false },
};

export default function SubscribeStatusPage() {
  return (
    <Suspense fallback={null}>
      <SubscribeStatusView />
    </Suspense>
  );
}
