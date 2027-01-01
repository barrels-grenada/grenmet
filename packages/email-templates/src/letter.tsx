import type { CSSProperties } from "react";
import { Fragment } from "react";
import { Body, Head, Html, Img, Link, Preview } from "react-email";
import type { CardAction, CardLogo } from "./components/layout";
import { bgcolorAttribute, safeLogo, safeUrl } from "./components/layout";
import { emailPalette } from "./components/palette";

/**
 * The personal letter: a short note from a named Barrels person to one
 * recipient (docs/email-design.md, "Letter"). It is for mail Barrels itself
 * sends, not for mail on behalf of a business (those use the card layout).
 *
 * Shape: a muted frame with the logo (or the company name as text), one white
 * card with "Hi <first name>,", paragraphs, an optional bold emphasis sentence,
 * one solid button, then "Best," and the sender's first name. Below the card:
 * the company name, the postal address and the optional unsubscribe and
 * preferences links.
 *
 * Text is escaped by React. Links must be absolute http(s) (anything else is
 * dropped with its button or footer link). The logo must be https. Colours are
 * explicit on every cell, and the card has a border, so a dark-mode client that
 * inverts the frame still shows the card's edge and the text.
 */

const FONT = "Arial, Helvetica, sans-serif";

export interface LetterEmailProps {
  companyName: string;
  emphasis?: string | null;
  logo?: CardLogo | null;
  paragraphs: string[];
  postalAddress: string;
  preferencesUrl?: string | null;
  preview?: string | null;
  primary?: CardAction | null;
  recipientFirstName: string;
  senderFirstName: string;
  subject: string;
  unsubscribeUrl?: string | null;
}

const REQUIRED_TEXT = [
  "senderFirstName",
  "recipientFirstName",
  "companyName",
  "postalAddress",
  "subject",
] as const;

const OPTIONAL_TEXT = [
  "emphasis",
  "preview",
  "unsubscribeUrl",
  "preferencesUrl",
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Paragraphs with a stable key each: the text, numbered when it repeats. */
function numberedParagraphs(
  paragraphs: readonly string[]
): { id: string; text: string }[] {
  const seen = new Map<string, number>();
  return paragraphs.map((text) => {
    const count = (seen.get(text) ?? 0) + 1;
    seen.set(text, count);
    return { id: `${count}:${text}`, text };
  });
}

/**
 * Validates the untyped JSON props FastAPI (or a preview) sends for `letter`.
 * Throws on the first problem; the render route turns that into an error for
 * the caller. Content is not judged here: React escapes it and the link rule
 * drops unsafe links.
 */
export function checkLetterProps(props: Record<string, unknown>): void {
  if (typeof props.subject !== "string" || props.subject === "") {
    throw new Error("letter subject must be non-empty text");
  }
  const missing = REQUIRED_TEXT.filter(
    (field) => typeof props[field] !== "string" || props[field] === ""
  );
  if (missing.length > 0) {
    throw new Error(`letter requires ${REQUIRED_TEXT.join(", ")}`);
  }
  const { paragraphs } = props;
  if (
    !Array.isArray(paragraphs) ||
    paragraphs.length === 0 ||
    !paragraphs.every((item) => typeof item === "string" && item !== "")
  ) {
    throw new Error("letter paragraphs must be a non-empty list of text");
  }
  for (const field of OPTIONAL_TEXT) {
    const value = props[field];
    if (value !== undefined && value !== null && typeof value !== "string") {
      throw new Error(`letter ${field} must be text`);
    }
  }
  const primary = props.primary;
  if (
    primary !== undefined &&
    primary !== null &&
    !(
      isRecord(primary) &&
      typeof primary.label === "string" &&
      typeof primary.url === "string"
    )
  ) {
    throw new Error("letter primary must have a label and a url");
  }
  const logo = props.logo;
  if (
    logo !== undefined &&
    logo !== null &&
    !(
      isRecord(logo) &&
      typeof logo.alt === "string" &&
      typeof logo.url === "string"
    )
  ) {
    throw new Error("letter logo must have an alt and a url");
  }
}

/** Outlook-only cell padding (`mso-padding-alt`); other clients ignore it. */
const OUTLOOK_BUTTON_PADDING = {
  msoPaddingAlt: "12px 24px",
} as CSSProperties;

function Button({ action }: { action: CardAction }) {
  const href = safeUrl(action.url);
  if (!href) {
    return null;
  }
  return (
    <table
      border={0}
      cellPadding={0}
      cellSpacing={0}
      role="presentation"
      style={{ margin: "8px 0 24px" }}
    >
      <tbody>
        <tr>
          <td
            {...bgcolorAttribute(emailPalette.letterAction)}
            style={{
              backgroundColor: emailPalette.letterAction,
              borderRadius: 8,
              // Outlook Classic ignores padding on links; it reads this on the
              // cell instead, so the button keeps its 44 px height there.
              ...OUTLOOK_BUTTON_PADDING,
            }}
          >
            <Link
              href={href}
              style={{
                display: "block",
                padding: "12px 24px",
                fontFamily: FONT,
                fontSize: 16,
                lineHeight: "20px",
                fontWeight: "bold",
                color: emailPalette.onAction,
                textDecoration: "none",
                textAlign: "center",
              }}
            >
              {action.label}
            </Link>
          </td>
        </tr>
      </tbody>
    </table>
  );
}

/** Below the card: company, postal address, and the links that are given and safe. */
function FooterRow({
  companyName,
  postalAddress,
  unsubscribeHref,
  preferencesHref,
}: {
  companyName: string;
  postalAddress: string;
  unsubscribeHref: string | null;
  preferencesHref: string | null;
}) {
  const footerLinks: { label: string; href: string }[] = [];
  if (unsubscribeHref) {
    footerLinks.push({ label: "Unsubscribe", href: unsubscribeHref });
  }
  if (preferencesHref) {
    footerLinks.push({ label: "Manage preferences", href: preferencesHref });
  }
  return (
    <tr>
      <td style={{ padding: "20px 8px 0", fontFamily: FONT }}>
        <p style={footerText}>
          <strong style={{ color: emailPalette.ink }}>{companyName}</strong>
          <br />
          {postalAddress}
        </p>
        {footerLinks.length > 0 ? (
          <p style={footerText}>
            {footerLinks.map((item, index) => (
              <Fragment key={item.label}>
                {index > 0 ? " | " : null}
                <Link
                  href={item.href}
                  style={{
                    color: emailPalette.secondaryText,
                    textDecoration: "underline",
                  }}
                >
                  {item.label}
                </Link>
              </Fragment>
            ))}
          </p>
        ) : null}
      </td>
    </tr>
  );
}

export function LetterEmail(props: LetterEmailProps) {
  const paragraphs = props.paragraphs;
  const primary = props.primary ?? null;
  const logo = safeLogo(props.logo);
  const unsubscribeHref = safeUrl(props.unsubscribeUrl);
  const preferencesHref = safeUrl(props.preferencesUrl);

  return (
    <Html dir="ltr" lang="en">
      <Head>
        <meta content="light" name="color-scheme" />
        <meta content="light" name="supported-color-schemes" />
      </Head>
      <Preview>{props.preview || props.subject}</Preview>
      <Body
        style={{
          backgroundColor: emailPalette.letterFrame,
          margin: 0,
          padding: 0,
        }}
      >
        <table
          {...bgcolorAttribute(emailPalette.letterFrame)}
          border={0}
          cellPadding={0}
          cellSpacing={0}
          role="presentation"
          style={{ backgroundColor: emailPalette.letterFrame }}
          width="100%"
        >
          <tbody>
            <tr>
              <td align="center" style={{ padding: "32px 16px" }}>
                <table
                  border={0}
                  cellPadding={0}
                  cellSpacing={0}
                  role="presentation"
                  style={{ width: "100%", maxWidth: 600 }}
                  width={600}
                >
                  <tbody>
                    {/* The frame: logo, or the company name when images are off. */}
                    <tr>
                      <td align="left" style={{ padding: "0 8px 20px" }}>
                        {logo ? (
                          <Img
                            alt={logo.alt}
                            height={36}
                            src={logo.url}
                            style={{ display: "block", height: 36, border: 0 }}
                          />
                        ) : (
                          <p
                            style={{
                              margin: 0,
                              fontFamily: FONT,
                              fontSize: 18,
                              lineHeight: "24px",
                              fontWeight: "bold",
                              color: emailPalette.ink,
                            }}
                          >
                            {props.companyName}
                          </p>
                        )}
                      </td>
                    </tr>
                    {/* The card: white, bordered so its edge survives dark mode. */}
                    <tr>
                      <td
                        {...bgcolorAttribute(emailPalette.card)}
                        style={{
                          backgroundColor: emailPalette.card,
                          border: `1px solid ${emailPalette.letterBorder}`,
                          borderRadius: 8,
                          padding: "32px 32px 28px",
                          fontFamily: FONT,
                          color: emailPalette.body,
                        }}
                      >
                        <p
                          style={bodyText}
                        >{`Hi ${props.recipientFirstName},`}</p>
                        {numberedParagraphs(paragraphs).map(({ id, text }) => (
                          <p key={id} style={bodyText}>
                            {text}
                          </p>
                        ))}
                        {props.emphasis ? (
                          <p
                            style={{
                              ...bodyText,
                              fontWeight: "bold",
                              color: emailPalette.ink,
                            }}
                          >
                            {props.emphasis}
                          </p>
                        ) : null}
                        {primary ? <Button action={primary} /> : null}
                        <p style={{ ...bodyText, margin: "0 0 4px" }}>Best,</p>
                        <p
                          style={{
                            ...bodyText,
                            margin: 0,
                            color: emailPalette.ink,
                          }}
                        >
                          {props.senderFirstName}
                        </p>
                      </td>
                    </tr>
                    <FooterRow
                      companyName={props.companyName}
                      postalAddress={props.postalAddress}
                      preferencesHref={preferencesHref}
                      unsubscribeHref={unsubscribeHref}
                    />
                  </tbody>
                </table>
              </td>
            </tr>
          </tbody>
        </table>
      </Body>
    </Html>
  );
}

const bodyText = {
  margin: "0 0 16px",
  fontSize: 16,
  lineHeight: "24px",
  color: emailPalette.body,
} as const;

const footerText = {
  margin: "0 0 12px",
  fontSize: 13,
  lineHeight: "20px",
  color: emailPalette.secondaryText,
} as const;

export const PreviewProps = {
  subject: "Welcome to Barrels Bookings",
  preview: "A short note from Eugine to get you started",
  logo: {
    url: "https://cdn.example.test/barrels-logo.png",
    alt: "Barrels",
  },
  companyName: "Barrels Grenada",
  postalAddress: "Barrels Grenada, St. George's, Grenada",
  recipientFirstName: "Ann",
  senderFirstName: "Eugine",
  paragraphs: [
    "Thank you for trying Barrels Bookings. I built it so small businesses can take bookings without a phone queue.",
    "Your account is ready. You can set up your services, your opening hours and your first booking page in about ten minutes.",
  ],
  emphasis: "Would you reply and tell me what kind of business you run?",
  primary: {
    label: "Open Barrels Bookings",
    url: "https://bookings.example.test/studio",
  },
  unsubscribeUrl: "https://auth.example.test/unsubscribe?token=sample",
  preferencesUrl: "https://auth.example.test/preferences?token=sample",
} satisfies LetterEmailProps;

LetterEmail.PreviewProps = PreviewProps;

export default LetterEmail;
