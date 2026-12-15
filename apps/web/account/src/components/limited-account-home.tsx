import type { NewsletterStatus } from "@barrelsgd/api-client";
import {
  confirmVerificationAction,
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

interface LimitedAccountHomeProps {
  readonly email: string;
  readonly newsletter: NewsletterStatus | null;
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
  verifyMessage,
}: LimitedAccountHomeProps) {
  const verifyText = verifyMessage ? VERIFY_MESSAGES[verifyMessage] : undefined;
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

      {newsletter?.status === "pending" ? (
        <p className="text-muted-foreground text-sm">
          You asked for the Barrels newsletter. We emailed you a link to
          confirm; nothing is sent until you click it. You can choose the
          newsletter here once your email is verified.
        </p>
      ) : (
        <p className="text-muted-foreground text-sm">
          You can choose the Barrels newsletter once your email is verified.
        </p>
      )}
    </main>
  );
}
