// Contact, newsletter and Notify me forms for barrels.gd. Progressive
// enhancement: the pages work as static HTML, and without JavaScript the forms
// are not sent (CSP form-action 'none', plus a noscript notice). Plain fetch to
// FastAPI. Notify me (#2495) opens an inline form on a coming-soon card; the
// build leaves those forms out when no Turnstile site key is set.
// The only third-party script is Cloudflare Turnstile, loaded on pages with
// a form and only when a site key was configured at build time.

import { API_ORIGIN as BUILD_API_ORIGIN } from "./api-config.mjs";
import { APP_NAMES } from "./app-names.mjs";
import {
  awaitingToken,
  CHECK_FAILED_TEXT,
  CHECKING_TEXT,
  createTokenGate,
  NOTIFY_SUCCESS,
  notifyResultText,
  notifyRoute,
  statusPageText,
  withToken,
} from "./form-logic.mjs";
import { TURNSTILE_SITE_KEY } from "./turnstile-config.mjs";

// The build chooses the API (api-origin.mjs): production only for the main
// branch, staging for every preview. A local preview talks to a locally running
// FastAPI, never production (#2183).
const API_ORIGIN =
  location.hostname === "localhost" || location.hostname === "127.0.0.1"
    ? "http://localhost:8000"
    : BUILD_API_ORIGIN;
// The site key names the barrels public site (organisation-owned, accepts contact).
// The site comes from the path, so the body carries no site field.
const CONTACT_URL = `${API_ORIGIN}/api/v1/contact/public/barrels/messages`;
const SUBSCRIBE_URL = `${API_ORIGIN}/api/v1/subscriptions`;

const TURNSTILE_SCRIPT =
  "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

const MESSAGES = {
  verificationFailed: "Verification failed. Please try again.",
  sending: "Sending…",
  rejected: "Check the highlighted fields and try again.",
  rateLimited:
    "Too many attempts from this connection. Wait a minute and try again.",
  failed: "We could not send this right now. Please try again later.",
  network:
    "We could not reach the server. Check your connection and try again.",
};

// Error text by HTTP status; 400 is a failed Turnstile check, 0 means no
// response at all (a network failure).
const ERROR_BY_STATUS = {
  0: MESSAGES.network,
  400: MESSAGES.verificationFailed,
  422: MESSAGES.rejected,
  429: MESSAGES.rateLimited,
};

const CONTACT_SUCCESS =
  "Thanks. Your message has been sent. We will reply to the email address you gave.";
const SUBSCRIBE_SUCCESS =
  "If this address can be subscribed, we have sent a confirmation email. Follow the link in it to finish.";

// The default result line: a 202 shows the API's message (or the fallback),
// any other status shows its fixed sentence.
const apiResultText = (success) => (code, data) =>
  code === 202
    ? (data.message ?? success)
    : (ERROR_BY_STATUS[code] ?? MESSAGES.failed);

function problemWith(field) {
  const value = field.value.trim();
  if (!value) return field.required ? "This field is required." : "";
  if (field.type === "email" && field.validity.typeMismatch)
    return "Enter a valid email address.";
  if (field.minLength > 0 && value.length < field.minLength)
    return `Use at least ${field.minLength} characters.`;
  if (field.maxLength >= 0 && value.length > field.maxLength)
    return `Use no more than ${field.maxLength} characters.`;
  return "";
}

function showProblem(field, message) {
  const error = document.getElementById(`${field.id}-error`);
  field.setAttribute("aria-invalid", message ? "true" : "false");
  if (error) {
    error.textContent = message;
    error.hidden = !message;
  }
}

function setStatus(element, text, tone) {
  element.textContent = text;
  element.className = `form-status${tone ? ` ${tone}` : ""}`;
}

let turnstileLoad;

function loadTurnstile() {
  turnstileLoad ??= new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.turnstile);
    script.onerror = () => reject(new Error("Turnstile failed to load"));
    document.head.append(script);
  });
  return turnstileLoad;
}

// Adds the Turnstile widget (explicit render, interaction-only) before the
// submit button. Without a site key nothing is rendered and no token is sent.
// A deferred form (Notify me, hidden until opened) renders it when start() runs.
function setupTurnstile(form, { deferred = false } = {}) {
  const gate = createTokenGate();
  const button = form.querySelector('button[type="submit"]');
  const state = {
    get token() {
      return gate.token;
    },
    wait: () => gate.wait(),
    widget: undefined,
    enabled: Boolean(TURNSTILE_SITE_KEY),
    started: false,
    start() {
      if (!state.enabled || state.started) return;
      state.started = true;
      const container = document.createElement("div");
      button.before(container);
      loadTurnstile()
        .then((turnstile) => {
          state.widget = turnstile.render(container, {
            sitekey: TURNSTILE_SITE_KEY,
            appearance: "interaction-only",
            // The usual widget is 300px wide; a small phone's card is not.
            size: container.clientWidth < 300 ? "compact" : "normal",
            callback: (token) => {
              gate.provide(token);
            },
            "error-callback": () => {
              gate.fail();
            },
            "expired-callback": () => {
              if (button.disabled) gate.fail();
              else state.reset();
            },
          });
        })
        .catch(() => {
          // Let a retry load the script and render the widget again.
          turnstileLoad = undefined;
          container.remove();
          state.started = false;
          gate.fail();
        });
    },
    reset() {
      gate.clear();
      if (state.widget === undefined) state.start();
      else window.turnstile?.reset(state.widget);
    },
  };
  if (!deferred) state.start();
  return state;
}

// Posts JSON. Resolves to the HTTP status (0 when there was no response) and,
// for a 202, the parsed body.
async function postJson(url, payload) {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data =
      response.status === 202 ? await response.json().catch(() => ({})) : {};
    return { code: response.status, data };
  } catch {
    return { code: 0, data: {} };
  }
}

// Options: url, body (form to payload), success (the honeypot line and the
// default 202 fallback), resultText (status, body to the result line; defaults
// to the API message), deferred (Turnstile starts on start()) and focusStatus
// (move focus to the result line). Returns { start } for a deferred widget.
function setupForm(
  form,
  {
    url,
    body,
    success,
    resultText = apiResultText(success),
    deferred = false,
    focusStatus = false,
    signup = false,
  }
) {
  const turnstile = setupTurnstile(form, { deferred });
  const status = form.querySelector(".form-status");
  const report = (
    text,
    tone,
    { moveFocus = focusStatus, unconfirmed = false } = {}
  ) => {
    const message =
      signup && tone === "error" && !unconfirmed
        ? `Your sign-up was not sent. ${text}`
        : text;
    setStatus(status, message, tone);
    if (moveFocus) status.focus();
  };
  const button = form.querySelector('button[type="submit"]');
  const fields = [...form.querySelectorAll("[data-validate]")];

  // One attempt: post the JSON, report the result, then fetch a fresh token.
  const send = async (payload) => {
    setStatus(status, MESSAGES.sending, "");
    const { code, data } = await postJson(url, payload);
    if (code === 202) form.reset();
    const unconfirmed = signup && (code === 0 || code >= 500);
    const message = unconfirmed
      ? "We could not confirm your sign-up. You can try again."
      : resultText(code, data);
    report(message, code === 202 ? "success" : "error", { unconfirmed });
    // Tokens are single-use: fetch a fresh one after every attempt.
    turnstile.reset();
    button.disabled = false;
  };

  for (const field of fields) {
    field.addEventListener("blur", () => {
      if (field.value) showProblem(field, problemWith(field));
    });
    field.addEventListener("input", () => {
      if (field.getAttribute("aria-invalid") === "true")
        showProblem(field, problemWith(field));
    });
  }

  form.addEventListener("submit", async (event) => {
    // Never fall back to a native submit: the URL would carry the email address.
    event.preventDefault();
    if (button.disabled) return;
    const problems = fields.map((field) => [field, problemWith(field)]);
    for (const [field, message] of problems) showProblem(field, message);
    const first = problems.find(([, message]) => message);
    if (first) {
      first[0].focus();
      report(MESSAGES.rejected, "error", { moveFocus: false });
      return;
    }

    // Honeypot: a filled hidden field is treated as a bot. Show success, send nothing.
    const honeypot = form.querySelector('input[name="website"]');
    if (honeypot?.value) {
      form.reset();
      setStatus(status, success, "success");
      return;
    }

    // No token yet (#2644): show a busy state, wait for the widget's callback,
    // then send on its own. A timeout or a widget error gives a clear message.
    button.disabled = true;
    let token = turnstile.token;
    if (awaitingToken(turnstile.enabled, token)) {
      setStatus(status, CHECKING_TEXT, "");
      const result = await turnstile.wait();
      if (result.error) {
        report(
          signup
            ? "Complete the human check and try again."
            : CHECK_FAILED_TEXT,
          "error"
        );
        turnstile.reset();
        button.disabled = false;
        return;
      }
      token = result.token;
    }

    await send(withToken(body(form), turnstile.enabled, token));
  });
  return { start: turnstile.start };
}

const value = (form, name) => form.elements.namedItem(name)?.value.trim() ?? "";

const contactForm = document.getElementById("contact-form");
if (contactForm)
  setupForm(contactForm, {
    url: CONTACT_URL,
    success: CONTACT_SUCCESS,
    body: (form) => ({
      name: value(form, "name"),
      email: value(form, "email"),
      subject: value(form, "subject"),
      message: value(form, "message"),
    }),
  });

const newsletterForm = document.getElementById("newsletter-form");
if (newsletterForm)
  setupForm(newsletterForm, {
    url: SUBSCRIBE_URL,
    success: SUBSCRIBE_SUCCESS,
    signup: true,
    resultText: (code, data) =>
      code === 422
        ? "Check the email address and try again."
        : apiResultText(SUBSCRIBE_SUCCESS)(code, data),
    body: (form) => ({ list_key: "barrels", email: value(form, "email") }),
  });

const statusText = document.getElementById("status-text");
if (statusText) {
  const status = statusPageText(
    new URLSearchParams(location.search),
    APP_NAMES
  );
  if (status) {
    statusText.textContent = status.text;
    const eyebrow = document.getElementById("status-eyebrow");
    if (eyebrow) eyebrow.textContent = status.eyebrow;
  }
}

// Notify me (#2495): each coming-soon card's link toggles its inline form. The
// link keeps its newsletter href, so without JavaScript it still goes there.
// Opening starts the Turnstile widget and moves focus to the email field. A
// second click, Close or Escape closes the form and returns focus to the link.
// Nothing is sent until the form submits.
// Reduced motion turns the scroll into a jump (#2746 review).
const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
for (const form of document.querySelectorAll("form[data-notify-form]")) {
  const id = form.dataset.notifyForm;
  const opener = document.getElementById(`notify-open-${id}`);
  const email = form.querySelector('input[name="email"]');
  const close = form.querySelector("[data-notify-close]");
  if (!(opener && email && close)) continue;
  const { start } = setupForm(form, {
    url: notifyRoute(API_ORIGIN, id),
    success: NOTIFY_SUCCESS,
    resultText: notifyResultText,
    deferred: true,
    focusStatus: true,
    signup: true,
    body: (current) => ({ email: value(current, "email") }),
  });
  const show = (open) => {
    form.hidden = !open;
    opener.setAttribute("aria-expanded", String(open));
  };
  const hide = () => {
    show(false);
    opener.focus();
  };
  opener.addEventListener("click", (event) => {
    // Never follow the newsletter link here: the form is the action.
    event.preventDefault();
    if (!form.hidden) {
      hide();
      return;
    }
    show(true);
    start();
    form.scrollIntoView({
      block: "nearest",
      behavior: reducedMotion.matches ? "auto" : "smooth",
    });
    email.focus();
  });
  close.addEventListener("click", hide);
  form.addEventListener("keydown", (event) => {
    if (event.key === "Escape") hide();
  });
}
