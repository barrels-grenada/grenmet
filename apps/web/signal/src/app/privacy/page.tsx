import { PrivacyChoicesButton } from "@barrelsgd/ui/components/consent-prompt";
import { PageIntro } from "@/components/editorial";

// OWNER REVIEW NEEDED: factual draft of what the site and API do today. The
// owner must confirm the wording, the contact route and the retention periods
// before this is treated as the official notice.
export const metadata = {
  title: "Privacy",
  description: "What Grenada Signal collects, why, and how it is handled.",
  alternates: { canonical: "/privacy" },
};

export default function PrivacyPage() {
  return (
    <article className="mx-auto max-w-3xl px-4 py-10 sm:px-8">
      <PageIntro eyebrow="Privacy" title="What we collect and why">
        <p>
          Reading Grenada Signal is free and needs no account. This page
          explains what is counted when you read it, and what is collected if
          you use the newsletter signup or send page feedback.
        </p>
      </PageIntro>
      <div className="space-y-6 text-lg leading-relaxed">
        <h2 className="font-serif text-3xl font-semibold">
          Analytics and cookies
        </h2>
        <p>
          We count every visit with PostHog, whether or not you accept
          analytics, and also when your browser sends Do Not Track or Global
          Privacy Control. Without your acceptance this uses no cookie and no
          identifier: PostHog receives your IP address and browser type, turns
          them into a code that changes every day so that one person is not
          counted twice in a day, and then discards both. With it we keep the
          section opened, the site version, the time you opened and left the
          page, your time zone and which page views belonged to the same visit.
          The only things kept in your browser are your own choice, if you make
          one, and PostHog&rsquo;s note that it must not follow this browser,
          with the time it was written.
        </p>
        <p>
          Further analytics is yours to accept or decline. Outside the European
          Union, Iceland, Liechtenstein, Norway, the United Kingdom, Gibraltar,
          Jersey, Guernsey and the Isle of Man it is on until you decline;
          inside them, or where we cannot tell, it is off until you accept. To
          know which, your browser asks Cloudflare, which serves this site, for
          your country. While analytics is on, Google Analytics and PostHog
          count the section of the site you opened (for example
          &ldquo;news&rdquo;), a few named actions such as opening a category or
          a download, and the version of the site. PostHog also receives a
          random visit id and tab id, and the time you leave the page. Neither
          receives your name, your email address or anything you type.
        </p>
        <p>
          Both services receive your IP address, because your browser contacts
          them directly. PostHog&rsquo;s location lookup is switched off. While
          analytics is on, Google Analytics sets cookies in your browser and
          PostHog stores an anonymous identifier there. There is no advertising
          and no recording of your screen. If you accept, we ask again after six
          months. A Decline is kept until you change it or your browser clears
          it.
        </p>
        <p>
          You can change your choice at any time; declining removes those
          cookies and the identifier.{" "}
          <PrivacyChoicesButton className="cursor-pointer font-semibold underline underline-offset-4" />
        </p>
        <h2 className="font-serif text-3xl font-semibold">Newsletter</h2>
        <p>
          When you subscribe we store your email address and the time of each
          step. We email you once to confirm the address; you are subscribed
          only after you click the link in that email. Every newsletter has an
          unsubscribe link.
        </p>
        <h2 className="font-serif text-3xl font-semibold">Page feedback</h2>
        <p>
          If you answer &ldquo;Was this page helpful?&rdquo; we store your
          answer, the page and any comment you type, with no name or email.
          Please do not put personal details in the comment.
        </p>
        <h2 className="font-serif text-3xl font-semibold">Spam protection</h2>
        <p>
          Forms are protected by Cloudflare Turnstile. Your browser contacts
          Cloudflare, which checks the request comes from a person and tells our
          server the result. Cloudflare processes that data under its own
          privacy policy.
        </p>
        <h2 className="font-serif text-3xl font-semibold">
          How long we keep it
        </h2>
        <ul className="list-disc space-y-1 pl-6">
          <li>
            A subscription you never confirm is deleted 7 days after the last
            confirmation email.
          </li>
          <li>
            If you unsubscribe, we delete your address and keep only a one-way
            code of it, so we can honour your choice and never email you again
            by mistake.
          </li>
          <li>Page feedback comments are deleted after 24 months.</li>
        </ul>
        <h2 className="font-serif text-3xl font-semibold">
          Questions or requests
        </h2>
        <p>
          To see, correct or delete your information, send a request through the
          contact page on the Barrels Grenada website at barrels.gd. Say which
          address you subscribed with and do not include passwords.
        </p>
      </div>
    </article>
  );
}
