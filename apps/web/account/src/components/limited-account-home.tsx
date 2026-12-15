import type { NewsletterStatus } from "@barrelsgd/api-client";
import {
  confirmVerificationAction,
  newsletterAction,
  sendVerificationCodeAction,
} from "@/app/verify-email/actions";
import { CodeField } from "@/components/code-field";
import {
  primaryButtonClass,
  secondaryButtonClass,
} from "@/components/form-styles";

const VERIFY_MESSAGES: Record<string, string> = {
  failed: "We couldn't check that code. Try again in a moment.",
  "send-failed": "We couldn't send a code. Try again in a moment.",
  sent: "We sent a 6-digit code to your email.",
  wrong: "That code is wrong or has expired. Ask for a new one.",
};

const NEWSLETTER_MESSAGES: Record<string, string> = {
  failed: "We couldn't save that. Try again in a moment.",
  off: "You are not on the newsletter.",
  pending:
    "Check your email: the newsletter starts only after you confirm there.",
};

interface LimitedAccountHomeProps {
  readonly email: string;
  readonly newsletter: NewsletterStatus | null;
  readonly newsletterMessage: string | undefined;
  readonly verifyMessage: string | undefined;
}

/**
 * The account home before the email is verified (#3976): a "Verify your email"
 * prompt with the code entry, and the newsletter choice. Plain forms, so both
 * work with scripts off. Everything else is closed until the email is verified.
 */
export function LimitedAccountHome({
  email,
  newsletter,
  newsletterMessage,
  verifyMessage,
}: LimitedAccountHomeProps) {
  const verifyText = verifyMessage ? VERIFY_MESSAGES[verifyMessage] : undefined;
  const newsletterText = newsletterMessage
    ? NEWSLETTER_MESSAGES[newsletterMessage]
    : undefined;
  return (
    <main
      className="mx-auto flex w-full max-w-xl flex-col gap-8 py-2"
      id="main-content"
    >
      <section
        aria-labelledby="verify-heading"
        className="border-border flex flex-col gap-4 rounded-lg border p-5"
      >
        <h1 className="text-xl font-semibold" id="verify-heading">
          Verify your email
        </h1>
        <p className="text-muted-foreground text-sm">
          Your account is open. Until you verify <strong>{email}</strong> you
          can't use apps, payments or the rest of your account. Enter the code
          we emailed you.
        </p>
        {verifyText ? (
          <p className="text-sm" role="status">
            {verifyText}
          </p>
        ) : null}
        <form
          action={confirmVerificationAction}
          className="flex flex-col gap-3"
        >
          <CodeField
            autoFocus
            id="verify-code"
            label="6-digit code"
            name="code"
          />
          <button className={primaryButtonClass} type="submit">
            Verify email
          </button>
        </form>
        <form action={sendVerificationCodeAction}>
          <button className={secondaryButtonClass} type="submit">
            Send me a new code
          </button>
        </form>
      </section>

      <section
        aria-labelledby="newsletter-heading"
        className="border-border flex flex-col gap-3 rounded-lg border p-5"
      >
        <h2 className="text-lg font-semibold" id="newsletter-heading">
          Barrels newsletter
        </h2>
        {newsletter?.status === "confirmed" ? (
          <p className="text-sm">You are on the newsletter.</p>
        ) : null}
        {newsletter?.status === "pending" ? (
          <p className="text-sm">
            We emailed you a link to confirm. Nothing is sent until you click
            it.
          </p>
        ) : null}
        {newsletterText ? (
          <p className="text-sm" role="status">
            {newsletterText}
          </p>
        ) : null}
        <form action={newsletterAction} className="flex flex-col gap-3">
          <label
            className="flex items-start gap-3 text-sm"
            htmlFor="newsletter"
          >
            <input
              className="mt-0.5 size-5 shrink-0"
              defaultChecked={newsletter?.status === "confirmed"}
              id="newsletter"
              name="newsletter"
              type="checkbox"
            />
            <span>
              Send me the Barrels newsletter. We email a link to confirm first,
              and you can stop it at any time.
            </span>
          </label>
          <button className={secondaryButtonClass} type="submit">
            Save
          </button>
        </form>
      </section>
    </main>
  );
}
