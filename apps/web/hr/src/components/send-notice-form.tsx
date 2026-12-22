"use client";

import type { NoticeTargetsPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useActionState, useEffect, useId, useRef } from "react";
import { noticeAction } from "@/app/[orgSlug]/notices/actions";
import { SELECT_CLASS } from "@/components/setup-field";
import type { NoticeState } from "@/lib/notice-state";
import {
  NOTICE_MESSAGE_MAX,
  NOTICE_START,
  NOTICE_TITLE_MAX,
  peopleLabel,
} from "@/lib/notice-state";

/**
 * Write, review, send. One form and one server action, so every step works
 * with scripts off. Buttons are disabled while a step is running, so a double
 * click sends once.
 */
export function SendNoticeForm({
  orgSlug,
  targets,
}: {
  orgSlug: string;
  targets: NoticeTargetsPublic;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<NoticeState, FormData>(
    noticeAction.bind(null, orgSlug),
    NOTICE_START
  );
  // A new step replaces the controls that had focus: move to its heading.
  const heading = useRef<HTMLHeadingElement>(null);
  const shown = useRef(state.step);
  useEffect(() => {
    if (shown.current !== state.step) {
      shown.current = state.step;
      heading.current?.focus();
    }
  }, [state.step]);

  const headingProps = {
    className: "text-lg font-semibold outline-none",
    ref: heading,
    tabIndex: -1,
  };

  if (state.step === "sent") {
    return (
      <form action={action} className="grid max-w-md gap-3">
        <h2 {...headingProps}>Notice sent</h2>
        <p role="status">
          Sent to {peopleLabel(state.recipients)} ({state.targetName}).
        </p>
        <div>
          <Button disabled={pending} name="intent" type="submit" value="new">
            Write another notice
          </Button>
        </div>
      </form>
    );
  }

  if (state.step === "confirm") {
    const { draft } = state;
    return (
      <form action={action} className="grid max-w-md gap-4">
        <h2 {...headingProps}>Check before you send</h2>
        <p>
          This goes to <strong>{peopleLabel(state.recipients)}</strong> (
          {state.targetName}). It cannot be taken back.
        </p>
        <dl className="space-y-3 rounded-lg border p-4">
          <div>
            <dt className="text-muted-foreground text-sm">Subject</dt>
            <dd className="font-medium break-words">{draft.title}</dd>
          </div>
          <div>
            <dt className="text-muted-foreground text-sm">Message</dt>
            <dd className="break-words whitespace-pre-wrap">{draft.message}</dd>
          </div>
        </dl>
        <input name="target" type="hidden" value={draft.target} />
        <input name="title" type="hidden" value={draft.title} />
        <input name="message" type="hidden" value={draft.message} />
        <div className="flex flex-wrap gap-3">
          <Button disabled={pending} name="intent" type="submit" value="send">
            {pending ? "Working…" : `Send to ${peopleLabel(state.recipients)}`}
          </Button>
          <Button
            disabled={pending}
            name="intent"
            type="submit"
            value="edit"
            variant="outline"
          >
            Back to editing
          </Button>
        </div>
      </form>
    );
  }

  const { draft, error } = state;
  return (
    <form
      action={action}
      aria-label="Send a notice"
      className="grid max-w-md gap-4"
    >
      <h2 {...headingProps}>Write the notice</h2>
      {error ? (
        <p className="text-destructive" role="alert">
          {error}
        </p>
      ) : null}
      <label className="grid gap-1" htmlFor={`${id}-target`}>
        Send to
        <select
          className={SELECT_CLASS}
          defaultValue={draft.target}
          id={`${id}-target`}
          name="target"
          required
        >
          <option value="">Choose a department or role</option>
          {targets.departments.length > 0 ? (
            <optgroup label="Departments">
              {targets.departments.map((item) => (
                <option key={item.id} value={`department:${item.id}`}>
                  {item.name} ({peopleLabel(item.recipients)})
                </option>
              ))}
            </optgroup>
          ) : null}
          {targets.roles.length > 0 ? (
            <optgroup label="Roles">
              {targets.roles.map((item) => (
                <option key={item.key} value={`role:${item.key}`}>
                  {item.name} ({peopleLabel(item.recipients)})
                </option>
              ))}
            </optgroup>
          ) : null}
        </select>
      </label>
      <label className="grid gap-1" htmlFor={`${id}-title`}>
        Subject
        <Input
          className="min-h-11"
          defaultValue={draft.title}
          id={`${id}-title`}
          maxLength={NOTICE_TITLE_MAX}
          name="title"
          required
        />
      </label>
      <label className="grid gap-1" htmlFor={`${id}-message`}>
        Message
        <Textarea
          defaultValue={draft.message}
          id={`${id}-message`}
          maxLength={NOTICE_MESSAGE_MAX}
          name="message"
          required
          rows={5}
        />
      </label>
      <p className="text-muted-foreground text-sm">
        Your name is shown with the notice. You are not sent a copy. You can
        send 10 notices an hour.
      </p>
      <div>
        <Button disabled={pending} name="intent" type="submit" value="review">
          {pending ? "Checking…" : "Review notice"}
        </Button>
      </div>
    </form>
  );
}
