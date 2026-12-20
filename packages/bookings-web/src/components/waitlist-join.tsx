"use client";

import type {
  BookingPublicProvider,
  BookingPublicService,
} from "@barrelsgd/api-client";
import type { KeyboardEvent } from "react";
import { useId, useRef, useState } from "react";
import { formatDay, localDay } from "../lib/booking-format";
import type {
  WaitlistActions,
  WaitlistFailureCode,
  WaitlistWindow,
} from "../lib/waitlist";
import {
  WAITLIST_CONFIRMATION,
  WAITLIST_WINDOW_LABELS,
  WAITLIST_WINDOWS,
  waitlistMessage,
} from "../lib/waitlist";
import { Turnstile } from "./turnstile";
import { TOKEN_LOADING_MESSAGE } from "./use-email-code";
import { useWaitlistCode } from "./use-waitlist-code";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const NAME_MAX = 120;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const NETWORK_MESSAGE =
  "We couldn't reach the booking service, so nothing was added to the waitlist. Please try again in a moment.";

export interface WaitlistJoinProps {
  actions: WaitlistActions;
  /** The day to wait for (YYYY-MM-DD): the day the visitor picked, or the first day shown. */
  day: string;
  /** The business's providers; only those that offer the service are listed. */
  providers: BookingPublicProvider[];
  /** The service chosen on step 1, or null when none is chosen yet. */
  serviceId: string | null;
  /** The business's services; the one chosen on step 1 is preselected. */
  services: BookingPublicService[];
  /** The business's IANA timezone: "today" for the date field's minimum. */
  timeZone: string;
  /** Cloudflare Turnstile public key; empty means no widget. */
  turnstileSiteKey: string;
}

/** Date field minimum: the business's today. Only known in the browser. */
function todayIn(timeZone: string): string {
  return localDay(new Date(), timeZone);
}

function validate(name: string, email: string, day: string): string | null {
  if (!DAY.test(day)) {
    return "Choose the day you would like to wait for.";
  }
  if (name.trim().length === 0) {
    return "Enter your name so the business can reach you.";
  }
  if (name.trim().length > NAME_MAX) {
    return `Keep your name to ${NAME_MAX} characters or fewer.`;
  }
  if (!EMAIL_SHAPE.test(email.trim())) {
    return "Enter an email address we can send a code to.";
  }
  return null;
}

/**
 * The waitlist join form for a day with no free times. Each step is the
 * booking flow's: an emailed code (its own Turnstile token, single use), then
 * the join with the proof. Nothing is held for anyone; the confirmation says so.
 */
export function WaitlistJoin({
  actions,
  day: initialDay,
  providers,
  services,
  serviceId: initialServiceId,
  timeZone,
  turnstileSiteKey,
}: WaitlistJoinProps) {
  const id = useId();
  const [serviceId, setServiceId] = useState(
    initialServiceId ?? services[0]?.id ?? ""
  );
  const [day, setDay] = useState(initialDay);
  const [providerId, setProviderId] = useState<string>("");
  const [windowChoice, setWindowChoice] = useState<WaitlistWindow>("any");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [website, setWebsite] = useState("");
  const [token, setToken] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [formError, setFormError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);
  const [joinedDay, setJoinedDay] = useState<string | null>(null);
  // The business has the waitlist switched off, or the day is not open at all:
  // the form is replaced by that plain message, once.
  const [replaced, setReplaced] = useState<WaitlistFailureCode | null>(null);
  const replaceOn = (code: WaitlistFailureCode | null) => {
    if (code === "closed" || code === "day_closed") {
      setReplaced(code);
    }
  };
  const calls: WaitlistActions = {
    confirmCode: actions.confirmCode,
    join: async (input) => {
      const outcome = await actions.join(input);
      if (!outcome.ok) {
        replaceOn(outcome.code);
      }
      return outcome;
    },
    requestCode: async (input) => {
      const outcome = await actions.requestCode(input);
      if (!outcome.ok) {
        replaceOn(outcome.code);
      }
      return outcome;
    },
  };

  const tokenMissing = Boolean(turnstileSiteKey) && !token;
  // A Turnstile token is single use: solve again after each call that spent it.
  const spendToken = () => {
    setToken(null);
    setResetKey((n) => n + 1);
  };

  const code = useWaitlistCode({
    actions: calls,
    binding: { day, email, serviceId },
    onFormError: setFormError,
    onTokenSpent: spendToken,
    token,
    tokenMissing,
  });

  const offered = providers.filter((p) => p.service_ids.includes(serviceId));

  // Set from the press itself, before any re-render: one call at a time.
  const inFlight = useRef(false);
  const runOnce = (task: () => Promise<void>) => {
    if (inFlight.current) {
      return;
    }
    inFlight.current = true;
    void task().finally(() => {
      inFlight.current = false;
    });
  };

  const join = async () => {
    const problem = validate(name, email, day);
    if (problem) {
      setFormError(problem);
      return;
    }
    if (tokenMissing) {
      setFormError(TOKEN_LOADING_MESSAGE);
      return;
    }
    setJoining(true);
    setFormError(null);
    try {
      const outcome = await calls.join({
        customerEmail: email.trim(),
        customerName: name.trim(),
        customerPhone: phone.trim() || null,
        day,
        emailProof: code.proof,
        providerId: providerId || null,
        serviceId,
        turnstileToken: token ?? "",
        website,
        window: windowChoice,
      });
      if (outcome.ok) {
        setJoinedDay(outcome.data.day);
        return;
      }
      if (outcome.code === "verification") {
        code.dropProof();
      }
      setFormError(outcome.message);
    } catch {
      setFormError(NETWORK_MESSAGE);
    } finally {
      setJoining(false);
      spendToken();
    }
  };

  if (replaced) {
    return (
      <section
        aria-labelledby={`${id}-title`}
        className="step waitlist"
        id="waitlist"
      >
        <h3 id={`${id}-title`}>Join the waitlist</h3>
        <p className="notice" role="status">
          {waitlistMessage(replaced)}
        </p>
      </section>
    );
  }

  if (joinedDay) {
    return (
      <section
        aria-labelledby={`${id}-title`}
        className="step waitlist"
        id="waitlist"
      >
        <h3 id={`${id}-title`}>You are on the waitlist</h3>
        <div className="notice" role="status">
          <p>{WAITLIST_CONFIRMATION}</p>
          <p>
            Waiting for <strong>{formatDay(joinedDay, true)}</strong>.
          </p>
        </div>
      </section>
    );
  }

  // This form sits inside the booking form, so it is not a <form> of its own:
  // its buttons are plain buttons, and Enter in a field does the step's action
  // here instead of submitting the booking.
  const advance = () => {
    // Nothing starts while a call is still out: Enter twice is one request.
    // The ref also covers a second press that lands before React has shown the
    // busy state (#2250).
    if (inFlight.current || joining || code.busy) {
      return;
    }
    if (code.stepOpen) {
      runOnce(code.verify);
      return;
    }
    if (code.isVerified) {
      runOnce(join);
      return;
    }
    const problem = validate(name, email, day);
    if (problem) {
      setFormError(problem);
      return;
    }
    runOnce(code.start);
  };

  const onFieldKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      advance();
    }
  };

  const primaryLabel = (): string => {
    if (code.isVerified) {
      return joining ? "Joining…" : "Join the waitlist";
    }
    return code.busy === "send" ? "Sending code…" : "Email me a code to join";
  };

  return (
    <section
      aria-labelledby={`${id}-title`}
      className="step waitlist"
      id="waitlist"
    >
      <h3 id={`${id}-title`}>Join the waitlist for this day</h3>
      <p className="muted">
        Nothing is free on this day for the service you chose. Leave your
        details and we will email you if a time opens. Times are not held for
        anyone, and the first person to book gets the time.
      </p>

      <div className="space-y-4">
        {services.length > 1 && (
          <fieldset className="chips">
            <legend>Service</legend>
            {services.map((service) => (
              <label className="chip" key={service.id}>
                <input
                  checked={service.id === serviceId}
                  disabled={code.stepOpen || joining}
                  name={`${id}-service`}
                  onChange={() => {
                    setServiceId(service.id);
                    setProviderId("");
                    code.dropProof();
                  }}
                  type="radio"
                  value={service.id}
                />
                <span>{service.name}</span>
              </label>
            ))}
          </fieldset>
        )}

        {offered.length > 0 && (
          <fieldset className="chips">
            <legend>Person</legend>
            <label className="chip">
              <input
                checked={providerId === ""}
                name={`${id}-provider`}
                onChange={() => setProviderId("")}
                type="radio"
                value=""
              />
              <span>Anyone</span>
            </label>
            {offered.map((provider) => (
              <label className="chip" key={provider.id}>
                <input
                  checked={providerId === provider.id}
                  name={`${id}-provider`}
                  onChange={() => setProviderId(provider.id)}
                  type="radio"
                  value={provider.id}
                />
                <span>{provider.name}</span>
              </label>
            ))}
          </fieldset>
        )}

        <fieldset className="chips">
          <legend>Time of day</legend>
          {WAITLIST_WINDOWS.map((option) => (
            <label className="chip" key={option}>
              <input
                checked={windowChoice === option}
                name={`${id}-window`}
                onChange={() => setWindowChoice(option)}
                type="radio"
                value={option}
              />
              <span>{WAITLIST_WINDOW_LABELS[option]}</span>
            </label>
          ))}
        </fieldset>

        <div className="field">
          <label htmlFor={`${id}-day`}>Day you would like</label>
          <input
            id={`${id}-day`}
            min={todayIn(timeZone)}
            name="waitlist-day"
            onChange={(e) => setDay(e.target.value)}
            onKeyDown={onFieldKeyDown}
            type="date"
            value={day}
          />
        </div>

        <div className="field">
          <label htmlFor={`${id}-name`}>Your name</label>
          <input
            autoComplete="name"
            id={`${id}-name`}
            maxLength={NAME_MAX}
            name="waitlist-name"
            onChange={(e) => setName(e.target.value)}
            onKeyDown={onFieldKeyDown}
            required
            type="text"
            value={name}
          />
        </div>

        <div className="field">
          <label htmlFor={`${id}-email`}>Email</label>
          <input
            autoComplete="email"
            id={`${id}-email`}
            inputMode="email"
            name="waitlist-email"
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={onFieldKeyDown}
            required
            spellCheck={false}
            type="email"
            value={email}
          />
        </div>

        <div className="field">
          <label htmlFor={`${id}-phone`}>Phone (optional)</label>
          <input
            autoComplete="tel"
            id={`${id}-phone`}
            inputMode="tel"
            name="waitlist-phone"
            onChange={(e) => setPhone(e.target.value)}
            onKeyDown={onFieldKeyDown}
            type="tel"
            value={phone}
          />
        </div>

        {/* Honeypot: people never see or fill it; a bot that does is dropped. */}
        <div aria-hidden="true" className="hp">
          <label>
            Leave this field empty
            <input
              autoComplete="off"
              name="website"
              onChange={(e) => setWebsite(e.target.value)}
              tabIndex={-1}
              type="text"
              value={website}
            />
          </label>
        </div>

        <Turnstile
          onToken={setToken}
          resetKey={resetKey}
          siteKey={turnstileSiteKey}
        />

        {code.stepOpen && (
          <div className="field">
            <p>
              We emailed a 6-digit code to <strong>{email.trim()}</strong>. It
              works for 10 minutes. Check your spam folder if you can't see it.
            </p>
            <label htmlFor={`${id}-code`}>Verification code</label>
            <input
              autoComplete="one-time-code"
              className="code-input"
              id={`${id}-code`}
              inputMode="numeric"
              name="waitlist-code"
              onChange={(e) => code.setCode(e.target.value)}
              onKeyDown={onFieldKeyDown}
              pattern="[0-9]*"
              spellCheck={false}
              type="text"
              value={code.code}
            />
            <p className="muted" role="status">
              {code.notice}
            </p>
            {code.error ? (
              <p className="field-error" role="alert">
                {code.error}
              </p>
            ) : null}
            <div className="code-actions">
              <button
                className="btn btn-solid"
                disabled={code.busy !== null}
                onClick={code.verify}
                type="button"
              >
                {code.busy === "verify" ? "Checking…" : "Confirm code"}
              </button>
              <button
                className="btn"
                disabled={code.cooldown > 0 || code.busy !== null}
                onClick={code.resend}
                type="button"
              >
                {code.cooldown > 0
                  ? `Resend code in ${code.cooldown}s`
                  : "Resend code"}
              </button>
              <button className="btn" onClick={code.closeStep} type="button">
                Change email
              </button>
            </div>
          </div>
        )}

        {formError && (
          <p className="field-error" role="alert">
            {formError}
          </p>
        )}

        {!code.stepOpen && (
          <button
            aria-disabled={joining || code.busy !== null}
            className="btn btn-solid"
            disabled={joining || code.busy !== null}
            onClick={advance}
            type="button"
          >
            {primaryLabel()}
          </button>
        )}
      </div>
    </section>
  );
}
