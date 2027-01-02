import { describe, expect, it } from "vitest";
import { emailPalette } from "./components/palette";
import { renderTemplate } from "./render";

const MSO_PADDING = /mso-padding-alt:\s*12px 24px/u;
const INVITATION_EXPIRY = /expires in (<!-- -->)?24(<!-- -->)? hours/u;
const RESET_EXPIRY =
  /works once and expires in (<!-- -->)?1 hour(<!-- -->)?\./u;
const WELCOME_BUTTON = /href="https:\/\/auth\.example\.test"/u;
const ROLE_ROW = /Your role[\s\S]*?member/u;
const INVITED_BY_ROW = /Invited by[\s\S]*?Alex Example/u;
const INVITE_DAYS = /expires in (<!-- -->)?7(<!-- -->)? days/u;

const base = {
  alerts: [],
  dateLabel: "28 Oct 2026",
  forecastLines: ["2026-10-28: high 31 °C, low 24 °C"],
  headline: "Today's update",
  hurricaneMode: false,
  listName: "GMS Weather Brief",
  posts: [],
  projectName: "Barrels Grenada",
  unsubscribeLink:
    "https://api.example.test/api/v1/subscriptions/unsubscribe?token=t",
};

describe("newsletter template", () => {
  it("renders the forecast and the one-click unsubscribe link", async () => {
    const { html, subject } = await renderTemplate("newsletter", base);
    expect(html).toContain("2026-10-28: high 31 °C, low 24 °C");
    expect(html).toContain(base.unsubscribeLink);
    expect(html).toContain("GMS Weather Brief");
    expect(html).not.toContain("Weather alerts in effect");
    expect(subject).toBe("GMS Weather Brief: Today's update");
  });

  it("links to the preferences page when one is given", async () => {
    const link =
      "https://gms.example.test/climate/newsletter/preferences?token=t";
    const { html } = await renderTemplate("newsletter", {
      ...base,
      preferencesLink: link,
    });
    expect(html).toContain("manage your subscriptions");
    expect(html).toContain(link.replace(/&/gu, "&amp;"));
  });

  it("omits the preferences sentence for mail that has no link", async () => {
    const { html } = await renderTemplate("newsletter", base);
    expect(html).not.toContain("manage your subscriptions");
  });

  it("puts the alerts block before the forecast when there are alerts", async () => {
    const { html } = await renderTemplate("newsletter", {
      ...base,
      alerts: [
        {
          areas: "Grenada",
          event: "Heavy rain",
          expires: "28 Oct 2026, 18:00",
          headline: "Yellow heavy rain warning",
          link: "https://weather.example.test/alerts/x",
        },
      ],
    });
    const alertsAt = html.indexOf("Weather alerts in effect");
    const forecastAt = html.indexOf("2026-10-28: high 31");
    expect(alertsAt).toBeGreaterThan(-1);
    expect(alertsAt).toBeLessThan(forecastAt);
    expect(html).toContain("Yellow heavy rain warning");
    expect(html).toContain("https://weather.example.test/alerts/x");
  });

  it("uses the digest subject the caller supplies", async () => {
    const { subject } = await renderTemplate("newsletter", {
      ...base,
      subject: "Weather alert: Flood - 28 Oct 2026",
    });
    expect(subject).toBe("Weather alert: Flood - 28 Oct 2026");
  });

  it("shows the test notice only when there is one", async () => {
    const plain = await renderTemplate("newsletter", base);
    expect(plain.html).not.toContain("This is a test copy");
    const test = await renderTemplate("newsletter", {
      ...base,
      testNotice:
        "This is a test copy for staff. It was not sent to subscribers.",
    });
    expect(test.html).toContain("This is a test copy for staff");
  });

  it("escapes post text", async () => {
    const { html } = await renderTemplate("newsletter", {
      ...base,
      posts: [
        {
          summary: "<img src=x onerror=alert(1)>",
          title: "<script>alert(1)</script>",
          url: "https://weather.example.test/stories/a",
        },
      ],
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x");
  });

  it("refuses to render without an unsubscribe link", async () => {
    await expect(
      renderTemplate("newsletter", { ...base, unsubscribeLink: "" })
    ).rejects.toThrow("newsletter requires");
  });
});

describe("superuser invitation template", () => {
  const invitation = {
    acceptLink: "https://auth.example.test/superuser-invite?token=t",
    inviterName: "Alex Example",
    projectName: "Barrels Grenada",
    validHours: 24,
  };

  it("carries the single-use link and the 24-hour window", async () => {
    const { html, subject } = await renderTemplate(
      "superuser-invitation",
      invitation
    );
    expect(html).toContain("Alex Example invited you");
    // React puts comment markers between the interpolated number and "hours".
    expect(html).toMatch(INVITATION_EXPIRY);
    expect(html).toContain(invitation.acceptLink.replace(/&/gu, "&amp;"));
    expect(subject).toBe(
      "You are invited to be an administrator of Barrels Grenada"
    );
  });

  it("refuses to render without its link", async () => {
    await expect(
      renderTemplate("superuser-invitation", { ...invitation, acceptLink: "" })
    ).rejects.toThrow("superuser-invitation requires");
  });
});

describe("account and invitation templates on the shared layout", () => {
  const amp = (value: string) => value.replace(/&/gu, "&amp;");

  it("reset password carries the link, the expiry and a text fallback link", async () => {
    const props = {
      projectName: "Barrels Grenada",
      resetLink: "https://auth.example.test/reset-password?token=t&x=1",
      username: "jane@example.test",
      validHours: 1,
    };
    const { html, subject, text } = await renderTemplate(
      "reset-password",
      props
    );
    expect(subject).not.toContain("token=");
    expect(html).toContain("Reset your password");
    expect(html).toContain("Hello jane@example.test,");
    expect(html).toContain(amp(props.resetLink));
    expect(html).toMatch(RESET_EXPIRY);
    expect(text).toContain(props.resetLink);
  });

  it("reset password refuses to render without its link", async () => {
    await expect(
      renderTemplate("reset-password", {
        projectName: "Barrels Grenada",
        resetLink: "",
        username: "jane@example.test",
        validHours: 1,
      })
    ).rejects.toThrow("reset-password requires");
  });

  it("welcome lists the username and email and links to sign in", async () => {
    const { html } = await renderTemplate("welcome", {
      email: "jane@example.test",
      firstName: "Jane",
      projectName: "Barrels Grenada",
      signInLink: "https://auth.example.test",
      username: "janesmith",
    });
    expect(html).toContain("Hi Jane,");
    expect(html).toContain("janesmith");
    expect(html).toContain("jane@example.test");
    expect(html).toMatch(WELCOME_BUTTON);
  });

  it("organisation invitation names the organisation, role and inviter", async () => {
    const link = "https://auth.example.test/organisations/accept?token=t";
    const { html, subject } = await renderTemplate("organisation-invitation", {
      acceptLink: link,
      inviterName: "Alex Example",
      organisationName: "Example Ltd",
      projectName: "Barrels Grenada",
      roleLabel: "member",
      validDays: 7,
    });
    expect(html).toContain("Join Example Ltd");
    expect(html).toMatch(ROLE_ROW);
    expect(html).toMatch(INVITED_BY_ROW);
    expect(html).toMatch(INVITE_DAYS);
    expect(html).toContain(link);
    expect(subject).not.toContain("token=");
  });

  it("subscription confirmation keeps the confirm and unsubscribe links", async () => {
    const confirm = "https://api.example.test/subscriptions/confirm?token=t";
    const unsubscribe =
      "https://api.example.test/subscriptions/unsubscribe?token=t";
    const { html } = await renderTemplate("subscription-confirm", {
      confirmLink: confirm,
      listName: "Grenada Signal",
      projectName: "Barrels Grenada",
      unsubscribeLink: unsubscribe,
    });
    expect(html).toContain("Confirm your subscription to Grenada Signal");
    expect(html).toContain("The link expires in 7 days");
    expect(html).toContain(confirm);
    expect(html).toContain(unsubscribe);
  });

  it("drops a link that is not http or https", async () => {
    const { html } = await renderTemplate("reset-password", {
      projectName: "Barrels Grenada",
      resetLink: "javascript:alert(1)",
      username: "jane@example.test",
      validHours: 1,
    });
    expect(html).not.toContain("javascript:");
  });
});

describe("card template", () => {
  const card = {
    subject: "Your booking is confirmed",
    eyebrow: "Sample Studio",
    chip: { label: "Confirmed", tone: "accent" as const },
    title: "Your booking is confirmed",
    greeting: "Hello Ann,",
    paragraphs: ["Thank you for booking."],
    rows: [{ label: "What", value: "Haircut with Alex" }],
    primary: {
      label: "Manage booking",
      url: "https://booking.example.test/manage/x",
    },
    secondary: [
      {
        label: "Add to Google Calendar",
        url: "https://calendar.google.com/render?action=TEMPLATE&text=Haircut",
      },
    ],
    footer: "You are getting this email because you booked.",
  };

  it("renders the card with its subject and a plain-text part", async () => {
    const { html, subject, text } = await renderTemplate("card", card);
    expect(subject).toBe("Your booking is confirmed");
    expect(html).toContain("Haircut with Alex");
    expect(html).toContain(`bgcolor="${emailPalette.accentDefault}"`);
    expect(text).toContain("Your booking is confirmed");
    expect(text).toContain("Haircut with Alex");
    expect(text).toContain("https://booking.example.test/manage/x");
    expect(text).not.toContain("<");
  });

  it("escapes every value", async () => {
    const { html } = await renderTemplate("card", {
      ...card,
      title: "<script>alert(1)</script>",
      rows: [{ label: "<b>What</b>", value: "<img src=x onerror=alert(1)>" }],
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("drops links that are not absolute http(s) URLs", async () => {
    const { html, text } = await renderTemplate("card", {
      ...card,
      primary: { label: "Manage booking", url: "javascript:alert(1)" },
      secondary: [
        { label: "Calendar", url: "data:text/html,<b>x</b>" },
        { label: "Relative", url: "/manage/x" },
        { label: "Spaced", url: "https://ok.example.test/a b" },
      ],
    });
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("data:text");
    expect(html).not.toContain("Manage booking");
    expect(html).not.toContain("Calendar");
    expect(html).not.toContain("Relative");
    expect(html).not.toContain("Spaced");
    expect(text).not.toContain("javascript:");
  });

  it("falls back to blue when the accent fails 4.5:1 against white", async () => {
    const { html } = await renderTemplate("card", {
      ...card,
      accent: "#ffff00",
    });
    expect(html).not.toContain("#ffff00");
    expect(html).toContain(`bgcolor="${emailPalette.accentDefault}"`);
  });

  it("renders a verification code as a large monospace block", async () => {
    const { html, text } = await renderTemplate("card", {
      ...card,
      code: "482913",
    });
    expect(html).toContain("482913");
    expect(html).toContain("Courier New");
    expect(text).toContain("482913");
  });

  it("shows an https logo at 40px with its alt text, and drops other logo URLs", async () => {
    const logo = {
      url: "https://cdn.example.test/logo.png",
      alt: "Sample Studio",
    };
    const shown = await renderTemplate("card", { ...card, logo });
    expect(shown.html).toContain('src="https://cdn.example.test/logo.png"');
    expect(shown.html).toContain('alt="Sample Studio"');
    expect(shown.html).toContain("height:40px");
    const plain = await renderTemplate("card", {
      ...card,
      logo: { url: "http://cdn.example.test/logo.png", alt: "Sample Studio" },
    });
    expect(plain.html).not.toContain("<img");
    expect(plain.text).toContain("Your booking is confirmed");
  });

  it("refuses to render without a subject, title or footer", async () => {
    await expect(
      renderTemplate("card", { ...card, subject: "" })
    ).rejects.toThrow("card requires");
    await expect(
      renderTemplate("card", { ...card, title: "" })
    ).rejects.toThrow("card requires");
    await expect(
      renderTemplate("card", { ...card, footer: "" })
    ).rejects.toThrow("card requires");
  });
});

describe("card template with a business brand (issue #1622)", () => {
  const brandedCard = {
    subject: "Your booking at Sample Studio is confirmed",
    eyebrow: "Sample Studio",
    chip: { label: "Confirmed", tone: "accent" as const },
    title: "Your booking is confirmed",
    paragraphs: ["Thank you for booking with Sample Studio."],
    rows: [{ label: "What", value: "Haircut with Alex" }],
    primary: {
      label: "Manage booking",
      url: "https://booking.example.test/manage/x",
    },
    footer: "You are getting this email because you booked.",
  };
  const logo = {
    url: "https://cdn.example.test/sample.png",
    alt: "Sample Studio",
  };

  it("uses the accent on the chip and button, with the logo and its alt text", async () => {
    const { html } = await renderTemplate("card", {
      ...brandedCard,
      accent: "#2563eb",
      logo,
    });
    expect(html).toContain('bgcolor="#2563eb"');
    expect(html).toContain('src="https://cdn.example.test/sample.png"');
    expect(html).toContain('alt="Sample Studio"');
  });

  it("without a logo there is no image, and the name is still in the text", async () => {
    const { html, text } = await renderTemplate("card", {
      ...brandedCard,
      accent: "#2563eb",
    });
    expect(html).not.toContain("<img");
    expect(html).toContain('bgcolor="#2563eb"');
    expect(text).toContain("Sample Studio");
  });

  it("a pale accent falls back to blue while the logo still shows", async () => {
    const { html } = await renderTemplate("card", {
      ...brandedCard,
      accent: "#ffff00",
      logo,
    });
    expect(html).not.toContain("#ffff00");
    expect(html).toContain(`bgcolor="${emailPalette.accentDefault}"`);
    expect(html).toContain('alt="Sample Studio"');
  });
});

describe("notification template on the shared layout", () => {
  it("returns a plain-text part with the title and body", async () => {
    const { html, text } = await renderTemplate("notification", {
      projectName: "Grenmet",
      title: "Leave approved",
      body: "Your leave was approved.",
      linkUrl: "https://gms.example.test/hr",
    });
    expect(html).toContain("Leave approved");
    expect(text).toContain("Your leave was approved.");
    expect(text).toContain("https://gms.example.test/hr");
  });
});

it.each([
  undefined,
  "#ffff00",
  emailPalette.clientAccent,
  emailPalette.accentDefault,
])(
  "uses the sender's accent or client navy for shared templates (%s)",
  async (accent) => {
    const link = "https://mail.example.test/open";
    const projectName = "Example";
    const expected =
      accent === emailPalette.accentDefault
        ? accent
        : emailPalette.clientAccent;
    const notification = await renderTemplate("notification", {
      accent,
      projectName,
      title: "Notice",
      body: "Details",
      linkUrl: link,
    });
    const confirmation = await renderTemplate("subscription-confirm", {
      accent,
      projectName,
      listName: "Updates",
      confirmLink: link,
      unsubscribeLink: link,
    });
    for (const result of [notification, confirmation]) {
      expect(result.html).toContain(`bgcolor="${expected}"`);
    }
  }
);

describe("letter template", () => {
  const letter = {
    subject: "Welcome to Barrels Bookings",
    preview: "A short note from Eugine",
    companyName: "Barrels Grenada",
    postalAddress: "Barrels Grenada, St. George's, Grenada",
    recipientFirstName: "Ann",
    senderFirstName: "Eugine",
    paragraphs: [
      "Thank you for trying Barrels Bookings.",
      "Your account is ready.",
    ],
    emphasis: "Would you reply and tell me what kind of business you run?",
    primary: {
      label: "Open Barrels Bookings",
      url: "https://bookings.example.test/studio",
    },
    unsubscribeUrl: "https://auth.example.test/unsubscribe?token=t",
    preferencesUrl: "https://auth.example.test/preferences?token=t",
  };

  it("gives Outlook the button padding on the cell", async () => {
    const { html } = await renderTemplate("letter", letter);
    expect(html).toMatch(MSO_PADDING);
  });

  it("renders the greeting, the paragraphs, the emphasis and the sign-off", async () => {
    const { html, subject } = await renderTemplate("letter", letter);
    expect(html).toContain("Hi Ann,");
    expect(html).toContain("Thank you for trying Barrels Bookings.");
    expect(html).toContain("Your account is ready.");
    expect(html).toContain(
      "Would you reply and tell me what kind of business you run?"
    );
    expect(html).toContain("Best,");
    expect(html).toContain(">Eugine<");
    expect(html).toContain("Open Barrels Bookings");
    expect(html).toContain('href="https://bookings.example.test/studio"');
    expect(subject).toBe("Welcome to Barrels Bookings");
  });

  it("drops the button when its URL is not an absolute http(s) address", async () => {
    for (const url of [
      "javascript:alert(1)",
      "/relative/path",
      "https://bad host.example.test",
    ]) {
      const { html } = await renderTemplate("letter", {
        ...letter,
        primary: { label: "Open Barrels Bookings", url },
      });
      expect(html).not.toContain("Open Barrels Bookings");
      expect(html).not.toContain("javascript:");
      expect(html).toContain("Best,");
    }
  });

  it("prints the unsubscribe and preferences links only when given", async () => {
    const full = await renderTemplate("letter", letter);
    expect(full.html).toContain("Unsubscribe");
    expect(full.html).toContain("Manage preferences");
    expect(full.html).toContain(letter.unsubscribeUrl);
    expect(full.html).toContain(letter.preferencesUrl.replace(/&/gu, "&amp;"));

    const bare = await renderTemplate("letter", {
      ...letter,
      unsubscribeUrl: undefined,
      preferencesUrl: null,
    });
    expect(bare.html).not.toContain("Unsubscribe");
    expect(bare.html).not.toContain("Manage preferences");
    expect(bare.text).toContain(letter.postalAddress);
    expect(bare.text).not.toContain("Unsubscribe");
  });

  it("has a plain-text part with the same content", async () => {
    const { text } = await renderTemplate("letter", letter);
    expect(text).toContain("Hi Ann,");
    expect(text).toContain("Thank you for trying Barrels Bookings.");
    expect(text).toContain(
      "Would you reply and tell me what kind of business you run?"
    );
    expect(text).toContain("Open Barrels Bookings");
    expect(text).toContain("https://bookings.example.test/studio");
    expect(text).toContain("Best,");
    expect(text).toContain("Eugine");
    expect(text).toContain("Barrels Grenada");
    expect(text).toContain(letter.postalAddress);
    expect(text).toContain("Unsubscribe");
    expect(text).toContain("Manage preferences");
  });

  it("escapes every text value", async () => {
    const { html, text } = await renderTemplate("letter", {
      ...letter,
      recipientFirstName: "<b>Ann</b>",
      paragraphs: ["<script>alert(1)</script> & more"],
      emphasis: "<img src=x onerror=alert(1)>",
      companyName: "Tom & Jerry",
    });
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("<img src=x");
    expect(html).not.toContain("<b>Ann</b>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt; &amp; more");
    expect(html).toContain("Tom &amp; Jerry");
    expect(text).toContain("Tom & Jerry");
  });

  it("refuses to render without the required fields", async () => {
    await expect(
      renderTemplate("letter", { ...letter, senderFirstName: "" })
    ).rejects.toThrow("letter requires");
    await expect(
      renderTemplate("letter", { ...letter, paragraphs: [] })
    ).rejects.toThrow("letter paragraphs");
  });
});

describe("letter template validation and links", () => {
  const letter = {
    subject: "Welcome to Barrels Bookings",
    companyName: "Barrels Grenada",
    postalAddress: "Barrels Grenada, St. George's, Grenada",
    recipientFirstName: "Ann",
    senderFirstName: "Eugine",
    paragraphs: ["Thank you for trying Barrels Bookings."],
  };

  it("rejects paragraphs that are not a non-empty list of text", async () => {
    for (const paragraphs of [[], "text", ["ok", 3], [""], null]) {
      await expect(
        renderTemplate("letter", { ...letter, paragraphs })
      ).rejects.toThrow("letter paragraphs must be a non-empty list of text");
    }
  });

  it("rejects a subject that is not text", async () => {
    await expect(
      renderTemplate("letter", { ...letter, subject: 42 })
    ).rejects.toThrow("letter subject must be non-empty text");
  });

  it("a missing logo shows the company name as text and no image", async () => {
    const { html, text } = await renderTemplate("letter", letter);
    expect(html).not.toContain("<img");
    expect(html).toContain("Barrels Grenada</p>");
    expect(text).toContain("Barrels Grenada");
  });

  it("an http logo is dropped: no image, the company name still shows", async () => {
    const { html } = await renderTemplate("letter", {
      ...letter,
      logo: { url: "http://cdn.example.test/logo.png", alt: "Barrels" },
    });
    expect(html).not.toContain("<img");
    expect(html).not.toContain("cdn.example.test");
    expect(html).toContain("Barrels Grenada</p>");
  });

  it("drops an unsafe unsubscribe link and keeps the safe preferences link", async () => {
    const { html, text } = await renderTemplate("letter", {
      ...letter,
      unsubscribeUrl: "javascript:alert(1)",
      preferencesUrl: "https://auth.example.test/preferences?token=t",
    });
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("Unsubscribe");
    expect(html).toContain("Manage preferences");
    expect(text).not.toContain("Unsubscribe");
  });

  it("drops unsafe preferences and unsubscribe URLs entirely", async () => {
    for (const url of [
      "/relative/path",
      "http://",
      "https://bad host.example.test",
    ]) {
      const { html } = await renderTemplate("letter", {
        ...letter,
        unsubscribeUrl: url,
        preferencesUrl: url,
      });
      expect(html).not.toContain("Unsubscribe");
      expect(html).not.toContain("Manage preferences");
      expect(html).not.toContain(`href="${url}"`);
    }
  });
});

describe("cap-alert template", () => {
  const cancellation = {
    alertLink: "https://weather.example.test/alerts/x",
    areas: "Grenada",
    capLink: "https://api.example.test/api/cap/x.xml",
    certainty: "Likely",
    event: "Flooding is over",
    headline: "Flood warning lifted",
    instruction: "You can go home.",
    label: "Weather alert cancelled",
    listName: "GMS weather alerts",
    projectName: "Barrels Grenada",
    reason: "The rain has moved away",
    severity: "Minor",
    unsubscribeLink: base.unsubscribeLink,
    urgency: "Past",
  };

  it("says that there are other parts only when there are", async () => {
    const more =
      "Other parts have their own area, level or time. Read the full warning.";
    const several = await renderTemplate("cap-alert", {
      ...cancellation,
      otherParts: more,
    });
    expect(several.html).toContain(more);
    const one = await renderTemplate("cap-alert", cancellation);
    expect(one.html).not.toContain("Other parts");
  });

  it("keeps the reason of a cancellation apart from what to do now", async () => {
    const { html } = await renderTemplate("cap-alert", cancellation);
    expect(html).toContain(
      "<strong>Reason:</strong> <!-- -->The rain has moved away"
    );
    expect(html).toContain(
      "<strong>What to do:</strong> <!-- -->You can go home."
    );
  });

  it("gives advice with the time in which it counts", async () => {
    const { html } = await renderTemplate("cap-alert", {
      ...cancellation,
      advice: "What the message said to do",
    });
    expect(html).toContain("<strong>What the message said to do:</strong>");
    expect(html).not.toContain("What to do");
  });

  it("shows separate times for warning validity and the expected hazard", async () => {
    const warning = {
      ...cancellation,
      effective: "24 Dec 2026, 16:41 AST",
      headline: "Flood warning",
      label: "Weather alert",
      reason: null,
    };
    const later = await renderTemplate("cap-alert", {
      ...warning,
      expectedFrom: "25 Dec 2026, 07:41 AST",
    });
    expect(later.text).toContain("Expected from: 25 Dec 2026, 07:41 AST");
    expect(later.text).toContain("Warning valid from: 24 Dec 2026, 16:41 AST");
    const same = await renderTemplate("cap-alert", warning);
    expect(same.text).toContain("Effective: 24 Dec 2026, 16:41 AST");
    expect(same.text).not.toContain("Expected from");
  });

  it("has no reason line for a warning", async () => {
    const { html } = await renderTemplate("cap-alert", {
      ...cancellation,
      reason: null,
    });
    expect(html).not.toContain("Reason:");
  });
});
