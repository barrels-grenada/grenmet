import {
  Body,
  Button,
  Container,
  Head,
  Hr,
  Html,
  Link,
  Preview,
  Section,
  Text,
} from "react-email";
import { emailPalette } from "./components/palette";

/**
 * A published CAP weather alert sent to confirmed subscribers of the alert
 * list. Carries only public alert content plus the recipient's own signed
 * unsubscribe link. CAP remains the source: the email links to the alert page
 * and to the CAP XML.
 */
export interface CapAlertEmailProps {
  /** The words before the instruction: whether and when it counts. */
  advice?: string | null;
  alertLink: string;
  areas: string;
  capLink: string;
  certainty: string;
  effective?: string | null;
  event: string;
  expectedFrom?: string | null;
  expires?: string | null;
  headline: string;
  instruction?: string | null;
  label: string;
  listName: string;
  /** That the warning has more parts than the one in this email. */
  otherParts?: string | null;
  projectName: string;
  /** Why a warning was cancelled; only on a cancellation. */
  reason?: string | null;
  severity: string;
  unsubscribeLink: string;
  urgency: string;
}

export function CapAlertEmail({
  projectName,
  listName,
  label,
  headline,
  event,
  severity,
  urgency,
  certainty,
  areas,
  effective,
  expectedFrom,
  expires,
  otherParts,
  advice,
  instruction,
  reason,
  alertLink,
  capLink,
  unsubscribeLink,
}: CapAlertEmailProps) {
  return (
    <Html dir="ltr" lang="en">
      <Head />
      <Preview>{headline}</Preview>
      <Body style={bodyStyle}>
        <Container style={container}>
          <Section style={header}>
            <Text style={eyebrow}>
              {projectName} · {label}
            </Text>
            <Text style={heading}>{headline}</Text>
          </Section>

          <Section style={content}>
            <Text style={paragraph}>
              <strong>{event}</strong>
              {areas ? ` for ${areas}` : ""}.
            </Text>
            {expectedFrom ? (
              <Text style={paragraph}>
                <strong>{`Expected from: ${expectedFrom}`}</strong>
              </Text>
            ) : null}
            <Text style={detail}>
              Severity: {severity}. Urgency: {urgency}. Certainty: {certainty}.
            </Text>
            {effective ? (
              <Text style={detail}>
                {expectedFrom ? "Warning valid from" : "Effective"}: {effective}
              </Text>
            ) : null}
            {expires ? <Text style={detail}>Expires: {expires}</Text> : null}
            {otherParts ? <Text style={paragraph}>{otherParts}</Text> : null}
            {reason ? (
              <Text style={paragraph}>
                <strong>Reason:</strong> {reason}
              </Text>
            ) : null}
            {instruction ? (
              <Text style={paragraph}>
                <strong>{`${advice || "What to do"}:`}</strong> {instruction}
              </Text>
            ) : null}

            <Section style={buttonSection}>
              <Button href={alertLink} style={button}>
                Read the full alert
              </Button>
            </Section>

            <Text style={detail}>
              Machine-readable CAP message: <Link href={capLink}>CAP XML</Link>
            </Text>

            <Hr style={divider} />

            <Text style={footer}>
              You receive this because you subscribed to {listName}. Do not rely
              on email alone in an emergency. Unsubscribe any time:{" "}
              <Link href={unsubscribeLink}>unsubscribe</Link>.
            </Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

CapAlertEmail.PreviewProps = {
  projectName: "Barrels Grenada",
  listName: "GMS weather alerts",
  label: "Weather alert",
  headline: "Flash flood warning for Grenada",
  event: "Flash flood warning",
  severity: "Severe",
  urgency: "Expected",
  certainty: "Likely",
  areas: "Grenada, Carriacou",
  effective: "18 Oct 2026, 14:30 AST",
  expires: "18 Oct 2026, 20:00 AST",
  instruction: "Avoid low-lying roads and river crossings.",
  alertLink: "https://weather.example.test/alerts/x",
  capLink: "https://api.example.test/api/cap/x.xml",
  unsubscribeLink:
    "https://api.example.test/api/v1/subscriptions/unsubscribe?token=x",
} satisfies CapAlertEmailProps;

export default CapAlertEmail;

// ─── Styles ──────────────────────────────────────────────────────────────────

const bodyStyle: React.CSSProperties = {
  backgroundColor: emailPalette.page,
  fontFamily: "Arial, Helvetica, sans-serif",
  margin: 0,
  padding: 0,
};

const container: React.CSSProperties = {
  backgroundColor: emailPalette.card,
  margin: "40px auto",
  maxWidth: "600px",
  borderRadius: "8px",
  overflow: "hidden",
};

const header: React.CSSProperties = {
  backgroundColor: emailPalette.card,
  padding: "32px 40px 0",
};

const eyebrow: React.CSSProperties = {
  color: emailPalette.muted,
  fontSize: "13px",
  letterSpacing: "0.04em",
  margin: "0 0 8px",
  textTransform: "uppercase",
};

const heading: React.CSSProperties = {
  color: emailPalette.ink,
  fontSize: "22px",
  fontWeight: "600",
  lineHeight: "1.4",
  margin: 0,
};

const content: React.CSSProperties = {
  padding: "16px 40px 32px",
};

const paragraph: React.CSSProperties = {
  color: emailPalette.secondaryText,
  fontSize: "16px",
  lineHeight: "1.6",
  margin: "12px 0",
};

const detail: React.CSSProperties = {
  color: emailPalette.secondaryText,
  fontSize: "14px",
  lineHeight: "1.5",
  margin: "4px 0",
};

const buttonSection: React.CSSProperties = {
  margin: "24px 0",
};

const button: React.CSSProperties = {
  backgroundColor: emailPalette.alertAction,
  borderRadius: "8px",
  color: emailPalette.onAction,
  display: "inline-block",
  fontSize: "16px",
  fontWeight: "600",
  padding: "12px 28px",
  textDecoration: "none",
};

const divider: React.CSSProperties = {
  borderColor: emailPalette.divider,
  margin: "24px 0",
};

const footer: React.CSSProperties = {
  color: emailPalette.muted,
  fontSize: "14px",
  lineHeight: "1.5",
  margin: 0,
};
