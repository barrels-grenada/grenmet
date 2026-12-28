import type { Metadata } from "next";
import { RequestList } from "@/components/request-list";
import { RequestStatus } from "@/components/request-status";
import { SectionHero } from "@/components/section-hero";

export const metadata: Metadata = {
  title: "Requests",
  description:
    "Send the airport a request online, or look up the state of one you sent.",
  alternates: { canonical: "/requests" },
};

export default function RequestsPage() {
  return (
    <>
      <SectionHero
        dek="Choose a form below. You get a reference number, and with it you can look up the state of your request."
        title="Requests"
      />
      <div className="mx-auto max-w-[80rem] space-y-14 px-5 py-14">
        <section>
          <h2 className="text-sign mb-6 font-extrabold">Send a request</h2>
          <RequestList />
        </section>
        <section
          className="bg-gaa-mist -mx-5 max-w-2xl scroll-mt-28 px-5 py-9 sm:mx-0 sm:rounded-[14px] sm:p-10"
          id="look-up"
        >
          <h2 className="text-sign mb-5 font-extrabold">Look up a request</h2>
          <RequestStatus />
        </section>
      </div>
    </>
  );
}
