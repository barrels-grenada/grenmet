import { textLinkClass } from "@/components/form-styles";
import { PRIVACY_URL, TERMS_URL } from "@/lib/terms";

const linkClass = `${textLinkClass} min-h-0 text-foreground underline`;

/**
 * "By continuing, you agree to the Terms and acknowledge the Privacy Notice."
 * Continuing is the agreement (#3419, #3444), so this line sits directly above the
 * sign-in button it covers ("Continue" or "Continue with Google"), at a readable
 * size. The links are underlined, not only coloured, keep the foreground colour and
 * open in a new tab so the typed email is not lost.
 */
export function AgreementLine() {
  return (
    <p className="text-body-sm text-muted-foreground text-center">
      By continuing, you agree to the{" "}
      <a
        className={linkClass}
        href={TERMS_URL}
        rel="noopener noreferrer"
        target="_blank"
      >
        Terms
        <span className="sr-only"> (opens in a new tab)</span>
      </a>{" "}
      and acknowledge the{" "}
      <a
        className={linkClass}
        href={PRIVACY_URL}
        rel="noopener noreferrer"
        target="_blank"
      >
        Privacy Notice
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
      .
    </p>
  );
}
