import type { Metadata } from "next";
import { SectionHero } from "@/components/section-hero";

// OWNER REVIEW NEEDED: factual draft of what the site and API do today. GAA
// (the client) and the owner must confirm wording, the contact address and the
// retention periods before this is treated as the official notice.
export const metadata: Metadata = {
  title: "Privacy",
  description:
    "What the Maurice Bishop International Airport website collects through its forms, how long it is kept, and how to ask about it.",
};

export default function PrivacyPage() {
  return (
    <>
      <SectionHero
        dek="What this website collects, how long we keep it, and how to ask about it."
        title="Privacy"
      />
      <div className="text-gaa-muted mx-auto max-w-[80rem] space-y-10 px-5 py-12 leading-relaxed lg:py-20 [&>section]:max-w-[70ch]">
        <section>
          <h2 className="text-gaa-ink text-[1.625rem] leading-tight font-extrabold tracking-[-0.02em]">
            Reading the site
          </h2>
          <p className="mt-2">
            You can read this site without an account. Optional analytics runs
            only if you accept it, and you can change that choice later.
          </p>
        </section>
        <section>
          <h2 className="text-gaa-ink text-[1.625rem] leading-tight font-extrabold tracking-[-0.02em]">
            Contact form
          </h2>
          <p className="mt-2">
            When you send a message we store your name, email address, subject
            and message, and email them to the Grenada Airports Authority so
            staff can reply. We use them only to answer you.
          </p>
        </section>
        <section>
          <h2 className="text-gaa-ink text-[1.625rem] leading-tight font-extrabold tracking-[-0.02em]">
            Request forms
          </h2>
          <p className="mt-2">
            When you send a request we store your name, email address, phone
            number if you give one, and your answers. Staff of the Grenada
            Airports Authority use them to handle the request and to answer you
            by email.
          </p>
          <p className="mt-2">
            For passenger assistance we ask which help you need, whether you are
            arriving or departing, the travel date and the flight number. You
            can add a short note. Please do not describe a health condition.
          </p>
        </section>
        <section>
          <h2 className="text-gaa-ink text-[1.625rem] leading-tight font-extrabold tracking-[-0.02em]">
            Page feedback
          </h2>
          <p className="mt-2">
            If you answer &ldquo;Was this page helpful?&rdquo; we store your
            answer, the page and any comment you type. It is not linked to your
            name or email. Please do not put personal details in the comment.
          </p>
        </section>
        <section>
          <h2 className="text-gaa-ink text-[1.625rem] leading-tight font-extrabold tracking-[-0.02em]">
            Spam protection
          </h2>
          <p className="mt-2">
            Forms are protected by Cloudflare Turnstile. When you use a form,
            your browser talks to Cloudflare, which checks that the request
            comes from a person and shares the result with our server.
            Cloudflare processes that data under its own privacy policy.
          </p>
        </section>
        <section>
          <h2 className="text-gaa-ink text-[1.625rem] leading-tight font-extrabold tracking-[-0.02em]">
            How long we keep it
          </h2>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>
              Contact messages are deleted 24 months after they are received.
            </li>
            <li>
              Requests: your contact details, your answers and our messages are
              removed a set number of days after the request is closed. Each
              form shows the number. For camera footage requests, we remove
              these details 90 days after we receive the request, even if it is
              still open. A request that stays untouched for two years is
              cleared as well.
            </li>
            <li>Page feedback comments are deleted after 24 months.</li>
          </ul>
        </section>
        <section>
          <h2 className="text-gaa-ink text-[1.625rem] leading-tight font-extrabold tracking-[-0.02em]">
            Questions or requests
          </h2>
          <p className="mt-2">
            To see, correct or delete what you sent us, email{" "}
            <a className="underline" href="mailto:gaa@gaa.gd">
              gaa@gaa.gd
            </a>{" "}
            and describe the message. Do not include passwords.
          </p>
          <p className="mt-2">
            A copy of your requests includes what staff are allowed to see under
            your email address: what you sent, our answers and the internal
            notes of staff. We do not check who types an address into a form, so
            the copy can also hold requests that somebody else sent with yours.
          </p>
        </section>
      </div>
    </>
  );
}
