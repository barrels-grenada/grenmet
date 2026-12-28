import type { NewsletterStatus } from "@barrelsgd/api-client";
import { newsletterSwitchAction } from "@/app/newsletter/actions";
import { secondaryButtonClass } from "@/components/form-styles";
import {
  ACCOUNT_FIELD,
  OTHER_ACCOUNT,
  OTHER_ACCOUNT_NOTICE,
} from "@/lib/page-account";

const MESSAGES: Record<string, string> = {
  failed: "We couldn't save that. Try again in a moment.",
  off: "You are off the Barrels newsletter.",
  [OTHER_ACCOUNT]: OTHER_ACCOUNT_NOTICE,
  on: "You are on the Barrels newsletter.",
};

/**
 * The Barrels newsletter on or off, for an account with a verified email (the
 * mailbox is already proven, so switching on needs no confirmation mail).
 */
export function NewsletterSwitch({
  account,
  message,
  newsletter,
}: {
  /** The account the page was drawn for: the choice counts for no other. */
  readonly account: string;
  readonly message: string | undefined;
  readonly newsletter: NewsletterStatus;
}) {
  const text = message ? MESSAGES[message] : undefined;
  return (
    <section
      aria-labelledby="newsletter-heading"
      className="border-border flex flex-col gap-3 rounded-lg border p-5"
    >
      <h2 className="text-lg font-semibold" id="newsletter-heading">
        Barrels newsletter
      </h2>
      {text ? (
        <p className="text-sm" role="status">
          {text}
        </p>
      ) : null}
      <form action={newsletterSwitchAction} className="flex flex-col gap-3">
        <input name={ACCOUNT_FIELD} type="hidden" value={account} />
        <label className="flex items-start gap-3 text-sm" htmlFor="newsletter">
          <input
            className="mt-0.5 size-5 shrink-0"
            defaultChecked={newsletter.status === "confirmed"}
            id="newsletter"
            name="newsletter"
            type="checkbox"
          />
          <span>Send me the Barrels newsletter</span>
        </label>
        <button className={secondaryButtonClass} type="submit">
          Save
        </button>
      </form>
    </section>
  );
}
