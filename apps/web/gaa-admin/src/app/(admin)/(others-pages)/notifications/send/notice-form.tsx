"use client";

import type {
  NoticeDepartmentOption,
  NoticeRoleOption,
  NoticeTargetsPublic,
  OrganisationPublic,
} from "@barrelsgd/api-client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { NativeSelect } from "@barrelsgd/ui/components/ui/native-select";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useEffect, useId, useRef, useState } from "react";
import { STEP_UP_AGAIN_MESSAGE } from "@/components/users/superuser-action-error";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import { reportError } from "@/lib/report-error";
import { sendNotice } from "./actions";

type Target = NoticeDepartmentOption | NoticeRoleOption;

function targetKey(target: Target) {
  return "id" in target ? `department:${target.id}` : `role:${target.key}`;
}

function people(count: number) {
  return count === 1 ? "1 person" : `${count.toLocaleString("en-GB")} people`;
}

function audience(target: Target) {
  const kind = "id" in target ? "Department" : "Role";
  return `${kind} · ${target.name} · ${people(target.recipients)}`;
}

const TITLE_LIMIT = 120;
const MESSAGE_LIMIT = 1000;

function textError(title: string, message: string) {
  if (!(title.trim() && message.trim())) {
    return "Enter a title and a message. Spaces alone do not count.";
  }
  if (title.length > TITLE_LIMIT) {
    return `Shorten the title to ${TITLE_LIMIT} characters or fewer.`;
  }
  if (message.length > MESSAGE_LIMIT) {
    return `Shorten the message to ${MESSAGE_LIMIT} characters or fewer.`;
  }
  return "";
}

export function NoticeForm({
  organisation,
  targets,
}: {
  organisation: OrganisationPublic;
  targets: NoticeTargetsPublic;
}) {
  const id = useId();
  const groups = [...targets.departments, ...targets.roles];
  const [selection, setSelection] = useState("");
  const target = groups.find((group) => targetKey(group) === selection);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [review, setReview] = useState<Target | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [reached, setReached] = useState<number | null>(null);
  const inFlight = useRef(false);
  const stepUp = useStepUpRetry();
  const locked = sending || stepUp.waiting;
  const dirty = reached === null && Boolean(title || message);

  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function confirm(afterStepUp = false) {
    if (!review || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    try {
      const result = await sendNotice(organisation.id, {
        title: title.trim(),
        message: message.trim(),
        ...("id" in review
          ? { department_id: review.id }
          : { role: review.key }),
      });
      if (result.sent) {
        setReached(result.sent.recipients);
      } else if (result.stepUp) {
        if (afterStepUp) setError(STEP_UP_AGAIN_MESSAGE);
        else stepUp.ask(() => confirm(true));
      } else {
        setError(result.error);
      }
    } catch (cause) {
      reportError(cause, "send-notice");
      setError(
        "Check with a recipient before retrying. Delivery is uncertain."
      );
    } finally {
      setReview(null);
      setSending(false);
      inFlight.current = false;
    }
  }

  if (reached !== null) {
    return (
      <div className="space-y-3 text-sm">
        <p className="font-medium wrap-anywhere" role="status">
          {reached === 0
            ? "The notice reached nobody."
            : `The notice reached ${people(reached)}.`}
        </p>
        <a className="text-info underline" href="/notifications/send">
          Write another notice
        </a>
      </div>
    );
  }

  const available = groups.some((group) => group.recipients > 0);
  return (
    <div className="bg-card space-y-4 rounded-xl border p-4 text-sm">
      <h2 className="text-lg font-semibold wrap-anywhere">
        {organisation.name}
      </h2>
      <form
        className="flex min-w-0 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!target || target.recipients < 1 || locked) return;
          const problem = textError(title, message);
          setError(problem);
          if (!problem) setReview(target);
        }}
      >
        <div className="grid min-w-0 gap-2">
          <Label htmlFor={`${id}-group`}>Department or role</Label>
          <NativeSelect
            className="max-w-full min-w-0"
            disabled={!available || locked}
            id={`${id}-group`}
            onChange={(event) => setSelection(event.target.value)}
            required
            value={selection}
          >
            <option value="">Choose a group</option>
            {groups.map((group) => (
              <option
                disabled={group.recipients < 1}
                key={targetKey(group)}
                value={targetKey(group)}
              >
                {audience(group)}
              </option>
            ))}
          </NativeSelect>
          <p className="text-muted-foreground wrap-anywhere" role="status">
            {target ? audience(target) : null}
            {available
              ? " Counts exclude you and may change before sending."
              : "Nobody can receive a notice. Ask an administrator for help."}
          </p>
        </div>
        {available ? (
          <>
            <div className="grid gap-2">
              <Label htmlFor={`${id}-title`}>Title</Label>
              <Input
                aria-describedby={`${id}-title-count`}
                disabled={locked}
                id={`${id}-title`}
                onChange={(event) => setTitle(event.target.value)}
                required
                value={title}
              />
              <span
                className="text-muted-foreground text-xs tabular-nums"
                id={`${id}-title-count`}
              >
                {title.length} / {TITLE_LIMIT} characters
              </span>
            </div>
            <div className="grid gap-2">
              <Label htmlFor={`${id}-message`}>Message</Label>
              <Textarea
                aria-describedby={`${id}-message-count`}
                className="max-h-64 min-h-32 min-w-0 resize-y"
                disabled={locked}
                id={`${id}-message`}
                onChange={(event) => setMessage(event.target.value)}
                required
                value={message}
              />
              <span
                className="text-muted-foreground text-xs tabular-nums"
                id={`${id}-message-count`}
              >
                {message.length} / {MESSAGE_LIMIT} characters
              </span>
            </div>
            {error ? (
              <p className="text-destructive" role="alert">
                {error}
              </p>
            ) : null}
            <Button className="self-start" disabled={locked} type="submit">
              {sending ? "Sending…" : "Review notice"}
            </Button>
          </>
        ) : null}
      </form>
      {stepUp.prompt}
      <AlertDialog
        onOpenChange={(open) => {
          if (!(open || inFlight.current)) setReview(null);
        }}
        open={review !== null}
      >
        <AlertDialogContent className="max-h-dvh overflow-y-auto wrap-anywhere">
          <AlertDialogTitle>Send this notice?</AlertDialogTitle>
          <AlertDialogDescription>
            {organisation.name} · {review ? audience(review) : null}
          </AlertDialogDescription>
          <div className="min-w-0 space-y-2 text-sm">
            <p className="font-semibold">{title.trim()}</p>
            <p className="whitespace-pre-wrap">{message.trim()}</p>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={sending}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={sending}
              onClick={() => confirm()}
              type="button"
            >
              {sending ? "Sending…" : "Send notice"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
