import { Body, Head, Html, Img, Link, Preview } from "react-email";
import { safeAccent } from "./colour";
import { emailPalette } from "./palette";

/**
 * The house email layout (docs/email-design.md): page background, white 600px
 * card, eyebrow, status chip, title, greeting, paragraphs, a code block, details
 * rows, money rows, one primary button, secondary buttons, a copy-the-link line,
 * policy lines, a quiet paragraph, a divider and a footer.
 *
 * Brand-neutral: every name and link comes from the caller. Text is escaped by
 * React; links must be absolute http(s) (anything else is dropped); the accent
 * falls back to the Barrels blue unless it clears 4.5:1 against white.
 */

const FONT = "Arial, Helvetica, sans-serif";

export interface CardRow {
  label: string;
  value: string;
}

export interface CardMoney extends CardRow {
  strong?: boolean;
}

export interface CardAction {
  label: string;
  url: string;
}

export interface CardChip {
  label: string;
  tone?: "accent" | "muted";
}

export interface CardLogo {
  alt: string;
  url: string;
}

export interface EmailLayoutProps {
  accent?: string | null;
  chip?: CardChip | null;
  code?: string | null;
  eyebrow?: string | null;
  footer: string;
  greeting?: string | null;
  linkFallback?: string | null;
  logo?: CardLogo | null;
  money?: CardMoney[];
  paragraphs?: string[];
  policy?: string[];
  preview?: string | null;
  primary?: CardAction | null;
  quiet?: string | null;
  quietLink?: CardAction | null;
  rows?: CardRow[];
  secondary?: CardAction[];
  title: string;
}

/** The URL when it is an absolute http(s) address with no spaces or control
 * characters; otherwise null (the caller then drops the link). */
export function safeUrl(value: string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code <= 32 || code === 127) {
      return null;
    }
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return null;
  }
  return url.hostname ? value : null;
}

/** A logo must be https: images are fetched from the business's own host. */
export function safeLogo(logo: CardLogo | null | undefined): CardLogo | null {
  const url = safeUrl(logo?.url);
  if (!(logo && url && new URL(url).protocol === "https:")) {
    return null;
  }
  return { url, alt: logo.alt };
}

/** The legacy bgcolor attribute (Outlook reads it; the style covers the rest). */
export function bgcolorAttribute(color: string): { bgcolor: string } {
  return { bgcolor: color };
}

function Button({
  action,
  accent,
  primary,
}: {
  action: CardAction;
  accent: string;
  primary: boolean;
}) {
  const background = primary ? accent : emailPalette.card;
  const text = primary ? emailPalette.onAction : accent;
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
      style={{ margin: "0 0 12px" }}
      width="100%"
    >
      <tbody>
        <tr>
          <td
            align="center"
            {...bgcolorAttribute(background)}
            style={{
              backgroundColor: background,
              border: primary ? "none" : `2px solid ${accent}`,
              borderRadius: 8,
              padding: "12px 24px",
            }}
          >
            <Link
              href={href}
              style={{
                display: "block",
                lineHeight: "20px",
                fontFamily: FONT,
                fontSize: 16,
                fontWeight: "bold",
                color: text,
                textDecoration: "none",
                textAlign: "center",
                borderRadius: 8,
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

function Details({ rows }: { rows: CardRow[] }) {
  if (rows.length === 0) {
    return null;
  }
  return (
    <table
      border={0}
      cellPadding={0}
      cellSpacing={0}
      role="presentation"
      style={{ margin: "8px 0 20px" }}
      width="100%"
    >
      <tbody>
        {rows.map((row) => (
          <tr key={`${row.label}:${row.value}`}>
            <td
              style={{
                width: 88,
                padding: "10px 12px 10px 0",
                borderTop: `1px solid ${emailPalette.detailDivider}`,
                color: emailPalette.muted,
                fontFamily: FONT,
                fontSize: 13,
                lineHeight: "20px",
              }}
              valign="top"
            >
              {row.label}
            </td>
            <td
              style={{
                padding: "10px 0",
                borderTop: `1px solid ${emailPalette.detailDivider}`,
                color: emailPalette.ink,
                fontFamily: FONT,
                fontSize: 15,
                lineHeight: "22px",
              }}
              valign="top"
            >
              {row.value}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Chip({ chip, accent }: { chip: CardChip; accent: string }) {
  const muted = chip.tone === "muted";
  const background = muted ? emailPalette.mutedChipBackground : accent;
  return (
    <table
      border={0}
      cellPadding={0}
      cellSpacing={0}
      role="presentation"
      style={{ margin: "0 0 16px" }}
    >
      <tbody>
        <tr>
          <td
            {...bgcolorAttribute(background)}
            style={{
              backgroundColor: background,
              borderRadius: 999,
              padding: "4px 12px",
              fontFamily: FONT,
              fontSize: 13,
              fontWeight: "bold",
              lineHeight: "18px",
              color: muted ? emailPalette.mutedChipText : emailPalette.onAction,
            }}
          >
            {chip.label}
          </td>
        </tr>
      </tbody>
    </table>
  );
}

function CodeBlock({ code }: { code: string }) {
  return (
    <table
      border={0}
      cellPadding={0}
      cellSpacing={0}
      role="presentation"
      style={{ margin: "8px 0 20px" }}
      width="100%"
    >
      <tbody>
        <tr>
          <td
            align="center"
            {...bgcolorAttribute(emailPalette.codeBackground)}
            style={{
              backgroundColor: emailPalette.codeBackground,
              borderRadius: 8,
              padding: "20px 16px",
              fontFamily: "'Courier New', Courier, monospace",
              fontSize: 32,
              lineHeight: "40px",
              fontWeight: "bold",
              letterSpacing: 6,
              color: emailPalette.ink,
            }}
          >
            {code}
          </td>
        </tr>
      </tbody>
    </table>
  );
}

function LinkFallback({
  accent,
  href,
}: {
  accent: string;
  href: string | null;
}) {
  if (!href) return null;
  return (
    <p style={{ ...quietText, margin: "0 0 16px" }}>
      If the button does not work, copy this link into your browser:
      <br />
      <Link
        href={href}
        style={{
          color: accent,
          wordBreak: "break-all",
          textDecoration: "underline",
        }}
      >
        {href}
      </Link>
    </p>
  );
}

function QuietNote({
  accent,
  link,
  linkHref,
  text,
}: {
  accent: string;
  link: { label: string } | null;
  linkHref: string | null;
  text: string | null | undefined;
}) {
  if (!text) return null;
  return (
    <p style={{ ...quietText, margin: "16px 0 0" }}>
      {text}
      {link ? (
        <>
          {" "}
          <Link
            href={linkHref ?? undefined}
            style={{
              color: accent,
              fontWeight: "bold",
              textDecoration: "underline",
            }}
          >
            {link.label}
          </Link>
        </>
      ) : null}
    </p>
  );
}

export function EmailLayout(props: EmailLayoutProps) {
  const accent = safeAccent(props.accent);
  const paragraphs = props.paragraphs ?? [];
  const rows = (props.rows ?? []).filter((row) => row.value);
  const money = (props.money ?? []).filter((row) => row.value);
  const primary =
    props.primary && safeUrl(props.primary.url) ? props.primary : null;
  const secondary = (props.secondary ?? []).filter((action) =>
    safeUrl(action.url)
  );
  const fallback = safeUrl(props.linkFallback);
  const logo = safeLogo(props.logo);
  const quietHref = props.quietLink ? safeUrl(props.quietLink.url) : null;
  const quietLink = props.quietLink && quietHref ? props.quietLink : null;

  return (
    <Html dir="ltr" lang="en">
      <Head>
        <meta content="light" name="color-scheme" />
        <meta content="light" name="supported-color-schemes" />
      </Head>
      <Preview>{props.preview || props.title}</Preview>
      <Body
        style={{ backgroundColor: emailPalette.page, margin: 0, padding: 0 }}
      >
        <table
          border={0}
          cellPadding={0}
          cellSpacing={0}
          role="presentation"
          width="100%"
          {...bgcolorAttribute(emailPalette.page)}
          style={{ backgroundColor: emailPalette.page }}
        >
          <tbody>
            <tr>
              <td align="center" style={{ padding: "32px 16px" }}>
                <table
                  {...bgcolorAttribute(emailPalette.card)}
                  border={0}
                  cellPadding={0}
                  cellSpacing={0}
                  role="presentation"
                  style={{
                    width: "100%",
                    maxWidth: 600,
                    backgroundColor: emailPalette.card,
                    borderRadius: 8,
                  }}
                  width={600}
                >
                  <tbody>
                    <tr>
                      <td
                        style={{
                          padding: "32px 40px",
                          fontFamily: FONT,
                          color: emailPalette.body,
                        }}
                      >
                        {logo ? (
                          <Img
                            alt={logo.alt}
                            height={40}
                            src={logo.url}
                            style={{
                              display: "block",
                              height: 40,
                              border: 0,
                              marginBottom: 16,
                            }}
                          />
                        ) : null}
                        {props.eyebrow ? (
                          <p
                            style={{
                              margin: "0 0 8px",
                              fontSize: 13,
                              letterSpacing: "0.04em",
                              textTransform: "uppercase",
                              color: emailPalette.muted,
                            }}
                          >
                            {props.eyebrow}
                          </p>
                        ) : null}
                        {props.chip ? (
                          <Chip accent={accent} chip={props.chip} />
                        ) : null}
                        <h1
                          style={{
                            margin: "0 0 16px",
                            fontSize: 24,
                            lineHeight: "32px",
                            fontWeight: "bold",
                            color: emailPalette.ink,
                          }}
                        >
                          {props.title}
                        </h1>
                        {props.greeting ? (
                          <p style={bodyText}>{props.greeting}</p>
                        ) : null}
                        {paragraphs.map((paragraph) => (
                          <p key={paragraph} style={bodyText}>
                            {paragraph}
                          </p>
                        ))}
                        {props.code ? <CodeBlock code={props.code} /> : null}
                        <Details rows={[...rows, ...money]} />
                        {primary ? (
                          <Button accent={accent} action={primary} primary />
                        ) : null}
                        {secondary.map((action) => (
                          <Button
                            accent={accent}
                            action={action}
                            key={action.label}
                            primary={false}
                          />
                        ))}
                        <LinkFallback accent={accent} href={fallback} />
                        {(props.policy ?? []).map((line) => (
                          <p key={line} style={policyText}>
                            {line}
                          </p>
                        ))}
                        <QuietNote
                          accent={accent}
                          link={quietLink}
                          linkHref={quietHref}
                          text={props.quiet}
                        />
                        <hr
                          style={{
                            border: 0,
                            borderTop: `1px solid ${emailPalette.divider}`,
                            margin: "24px 0",
                          }}
                        />
                        <p
                          style={{
                            margin: 0,
                            fontSize: 13,
                            lineHeight: "20px",
                            color: emailPalette.muted,
                          }}
                        >
                          {props.footer}
                        </p>
                      </td>
                    </tr>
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
  margin: "0 0 12px",
  fontSize: 16,
  lineHeight: "24px",
  color: emailPalette.body,
} as const;

const quietText = {
  margin: 0,
  fontSize: 14,
  lineHeight: "21px",
  color: emailPalette.muted,
} as const;

const policyText = {
  margin: "0 0 12px",
  fontSize: 14,
  lineHeight: "21px",
  color: emailPalette.secondaryText,
} as const;
