"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { Turnstile } from "@barrelsgd/ui/components/ui/turnstile";
import type { FormState } from "@barrelsgd/ui/lib/form-state";
import { useState } from "react";
import {
  CONTACT_SUBJECTS,
  firstContactError,
  parseContact,
} from "@/lib/contact";
import { submitContact } from "@/lib/contact-api";
import { env } from "@/lib/env";
import { reportError } from "@/lib/report-error";

/** The size of the fields on the request forms: easy to tap, and no zoom on a phone. */
const CONTROL = "h-12 bg-white text-[17px] md:text-[17px]";

export function ContactForm() {
  const [state, setState] = useState<FormState>({ status: "idle" });
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileReset, setTurnstileReset] = useState(0);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const parsed = parseContact(data);
    if (!parsed.success) {
      setState({
        status: "error",
        message: firstContactError(parsed.error),
      });
      return;
    }
    setState({ status: "submitting" });
    try {
      const result = await submitContact({
        apiUrl: env.NEXT_PUBLIC_API_URL,
        input: { ...parsed.data, turnstileToken: turnstileToken ?? undefined },
      });
      if (!result.ok) {
        setTurnstileReset((n) => n + 1);
        setState({ status: "error", message: result.message });
        return;
      }
      form.reset();
      setTurnstileReset((n) => n + 1);
      setState({ status: "success" });
    } catch (error) {
      reportError(error, "mbia-contact");
      setState({
        status: "error",
        message: "Could not reach the server. Please try again.",
      });
    }
  }

  return (
    <form className="space-y-5" onSubmit={handleSubmit}>
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="contact-name">Name</Label>
          <Input
            autoComplete="name"
            className={CONTROL}
            id="contact-name"
            name="name"
            required
          />
        </div>
        <div className="space-y-2">
          <Label htmlFor="contact-email">Email</Label>
          <Input
            autoComplete="email"
            className={CONTROL}
            id="contact-email"
            name="email"
            required
            type="email"
          />
        </div>
      </div>
      <div className="space-y-2">
        <Label htmlFor="contact-subject">Subject</Label>
        <NativeSelect
          className="w-full [&_select]:h-12 [&_select]:bg-white [&_select]:text-[17px]"
          id="contact-subject"
          name="subject"
        >
          {CONTACT_SUBJECTS.map((subject) => (
            <NativeSelectOption key={subject} value={subject}>
              {subject}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-2">
        <Label htmlFor="contact-message">Message</Label>
        <Textarea
          className="min-h-36 bg-white text-[17px] md:text-[17px]"
          id="contact-message"
          name="message"
          required
          rows={6}
        />
      </div>
      <Turnstile
        onToken={setTurnstileToken}
        resetKey={turnstileReset}
        siteKey={env.NEXT_PUBLIC_TURNSTILE_SITE_KEY}
      />
      <Button
        className="bg-gaa-green hover:bg-gaa-deep min-h-13 px-6 pt-0.5 text-[17px] font-extrabold text-white"
        disabled={state.status === "submitting"}
        type="submit"
      >
        {state.status === "submitting" ? "Sending…" : "Send message"}
      </Button>
      {state.status === "success" && (
        <p className="text-gaa-status-ontime text-sm" role="status">
          Thank you. Your message has been received.
        </p>
      )}
      {state.status === "error" && (
        <p className="text-gaa-status-cancelled text-sm" role="alert">
          {state.message}
        </p>
      )}
    </form>
  );
}
