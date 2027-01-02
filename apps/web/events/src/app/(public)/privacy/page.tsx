import type { Metadata } from "next";

// OWNER REVIEW NEEDED: factual draft of what the site and API do today. The
// owner must confirm the wording, the contact route and any retention period
// for account and event data (none is automated yet) before this is official.
export const metadata: Metadata = {
  title: "Privacy",
  description:
    "What Barrels Events collects, how long it is kept, and how to ask about it.",
};

export default function PrivacyPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="font-display text-heading-base sm:text-heading-md font-bold tracking-tight">
        Privacy
      </h1>
      <p className="text-body-base text-muted-foreground">
        You can browse the calendar without signing in. This page explains what
        is collected when you do more.
      </p>
      <section className="space-y-2">
        <h2 className="text-body-base font-semibold">Signing in</h2>
        <p className="text-body-base text-muted-foreground">
          Sign-in uses the shared Barrels sign-in service. We store your name
          and email address and the details you choose to add to your profile,
          such as parish and interests. Sign-in codes are sent to your email.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="text-body-base font-semibold">
          Events, RSVPs and messages
        </h2>
        <p className="text-body-base text-muted-foreground">
          We store the RSVPs you make, groups you join, events you suggest and
          messages you send through the site, so organisers and other members
          can see what you chose to share with them.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="text-body-base font-semibold">Analytics and cookies</h2>
        <p className="text-body-base text-muted-foreground">
          We count every visit to the home page and the event and group pages
          with PostHog, whether or not you accept analytics, and also when your
          browser sends Do Not Track or Global Privacy Control. Without your
          acceptance this uses no cookie and no identifier: PostHog receives
          your IP address and browser type, turns them into a code that changes
          every day so that one person is not counted twice in a day, and then
          discards both. With it we keep the section opened, the site version,
          the time you opened and left the page, your time zone and which page
          views belonged to the same visit. The only things kept in your browser
          are your own choice, if you make one, and PostHog&rsquo;s note that it
          must not follow this browser, with the time it was written.
        </p>
        <p className="text-body-base text-muted-foreground">
          Further analytics is yours to accept or decline. Outside the European
          Union, Iceland, Liechtenstein, Norway, the United Kingdom, Gibraltar,
          Jersey, Guernsey and the Isle of Man it is on until you decline;
          inside them, or where we cannot tell, it is off until you accept. It
          runs only on the home page and the event and group pages. While it is
          on, Google Analytics and PostHog count which section of the site was
          opened and the version of the site. PostHog also receives a random
          visit id and tab id, and the time you leave the page. If you are
          signed in, PostHog counts you under your Barrels account number, an
          internal number and not your name or email address. If your profile
          has a date of birth that shows you are under 13, none of this further
          analytics runs: your visit is only counted as described above. Neither
          service receives your name, your email address or anything you type,
          and member and organiser pages are left out.
        </p>
        <p className="text-body-base text-muted-foreground">
          Both services receive your IP address, because your browser contacts
          them directly. PostHog&rsquo;s location lookup is switched off. While
          analytics is on, Google Analytics sets cookies in your browser and
          PostHog stores an identifier there. There is no advertising and no
          recording of your screen. You can change your choice at any time with
          &ldquo;Privacy choices&rdquo; at the bottom of the page; declining
          removes those cookies and the identifier. A Decline is kept until you
          change it or your browser clears it.
        </p>
        <p className="text-body-base text-muted-foreground">
          Separately, event pages, ticket checkout and order confirmation send
          PostHog a small count with no cookie and nothing stored in your
          browser: the page type and the event&rsquo;s internal id. PostHog
          receives your IP address with it. Do Not Track and Global Privacy
          Control switch this off.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="text-body-base font-semibold">Spam protection</h2>
        <p className="text-body-base text-muted-foreground">
          Forms that send email or store your details are protected by
          Cloudflare Turnstile. Your browser contacts Cloudflare, which checks
          the request comes from a person and tells our server the result.
          Cloudflare processes that data under its own privacy policy.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="text-body-base font-semibold">How long we keep it</h2>
        <p className="text-body-base text-muted-foreground">
          Account, RSVP and message data is kept while your account exists.
          Across Barrels Grenada sites, email signups that are never confirmed
          are deleted 7 days after the last confirmation email, unsubscribed
          addresses are kept only as a one-way code, and page-feedback comments
          are deleted after 24 months.
        </p>
      </section>
      <section className="space-y-2">
        <h2 className="text-body-base font-semibold">Questions or requests</h2>
        <p className="text-body-base text-muted-foreground">
          To see, correct or delete your information, send a request through the
          contact page on the Barrels Grenada website at barrels.gd. Say which
          email address you use here and do not include passwords.
        </p>
      </section>
    </div>
  );
}
