const TERMS_URL = "https://barrels.gd/terms";
const PRIVACY_URL = "https://barrels.gd/privacy";

const linkClass = "text-foreground underline underline-offset-2";

/**
 * "By continuing, you agree to the Terms and acknowledge the Privacy Notice."
 * The same line as auth.barrels.gd (#3419, #3444): continuing is the agreement, so it
 * sits directly above the button it covers. Plain links, so it reads with scripts
 * off; they open in a new tab so the typed email is not lost.
 */
export function AgreementLine() {
  return (
    <p className="text-body-sm text-muted-foreground">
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
