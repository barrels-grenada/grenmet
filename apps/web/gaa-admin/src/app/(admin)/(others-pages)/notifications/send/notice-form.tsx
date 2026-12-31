"use client";

import type {
  NoticeDepartmentOption,
  NoticeRoleOption,
  NoticeTargetsPublic,
  OrganisationPublic,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { NativeSelect } from "@barrelsgd/ui/components/ui/native-select";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { STEP_UP_AGAIN_MESSAGE } from "@/components/users/superuser-action-error";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import {
  beforeWrite,
  showAccountChange,
  writeWentThrough,
} from "@/lib/page-account-client";
import { reportError } from "@/lib/report-error";
import { sendNotice } from "./actions";
import { MESSAGE_LIMIT } from "./notice-limits";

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

function messageCount(length: number) {
  const remaining = MESSAGE_LIMIT - length;
  if (remaining < 0 || remaining > 100) {
    return `${length} / ${MESSAGE_LIMIT} characters`;
  }
  return remaining === 1 ? "1 character left" : `${remaining} characters left`;
}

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

export function NoticeHeader({
  dirty = false,
  sending = false,
}: {
  dirty?: boolean;
  sending?: boolean;
}) {
  const back =
    dirty || sending ? (
      <AlertDialog>
        <AlertDialogTrigger
          className="text-info text-sm underline disabled:opacity-50"
          disabled={sending}
        >
          Back to notifications
        </AlertDialogTrigger>
        <AlertDialogContent>
          <AlertDialogTitle>Discard this draft?</AlertDialogTitle>
          <AlertDialogDescription>
            Your title and message will be lost if you leave.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction render={<Link href="/notifications" />}>
              Discard draft
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    ) : (
      <Link className="text-info text-sm underline" href="/notifications">
        Back to notifications
      </Link>
    );
  return (
    <PageHeader
      actions={back}
      description="You can send up to 10 notices an hour. Drafts are lost when you leave."
      title="Send a notice"
    />
  );
}

export function NoticeForm({
  organisation,
  targets,
}: {
  organisation: OrganisationPublic;
  targets: NoticeTargetsPublic;
}) {
  const id = useId();
  const user = useSessionUser();
  const groups = [...targets.departments, ...targets.roles];
  const [selection, setSelection] = useState("");
  const target = groups.find((group) => targetKey(group) === selection);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [review, setReview] = useState<Target | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [unconfirmed, setUnconfirmed] = useState(0);
  const [reached, setReached] = useState<number | null>(null);
  const resultLine = useRef<HTMLParagraphElement>(null);
  const inFlight = useRef(false);
  const section = useRef<HTMLDivElement>(null);
  const stepUp = useStepUpRetry(section);
  const locked = sending || stepUp.waiting;
  const dirty = reached === null && Boolean(title || message);

  useEffect(() => {
    if (reached !== null) resultLine.current?.focus();
  }, [reached]);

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
    const sent = beforeWrite();
    try {
      const result = await sendNotice(
        organisation.id,
        {
          title: title.trim(),
          message: message.trim(),
          ...("id" in review
            ? { department_id: review.id }
            : { role: review.key }),
        },
        user.id
      );
      if (result.sent) {
        writeWentThrough(sent);
        setReached(result.sent.recipients);
      } else if (result.stepUp) {
        if (afterStepUp) setError(STEP_UP_AGAIN_MESSAGE);
        else stepUp.ask(() => confirm(true));
      } else if (result.uncertain) {
        setUnconfirmed((count) => count + 1);
      } else {
        if (result.signedIn)
          showAccountChange(user, result.signedIn, sent.path);
        setError(result.error);
      }
    } catch (cause) {
      reportError(cause, "send-notice");
      setUnconfirmed((count) => count + 1);
    } finally {
      setReview(null);
      setSending(false);
      inFlight.current = false;
    }
  }

  if (reached !== null) {
    return (
      <>
        <NoticeHeader />
        <div className="space-y-3 text-sm">
          <p
            className="font-medium wrap-anywhere"
            ref={resultLine}
            role="status"
            tabIndex={-1}
          >
            {reached === 0
              ? "The notice reached nobody."
              : `The notice reached ${people(reached)}.`}
          </p>
          <a className="text-info underline" href="/notifications/send">
            Write another notice
          </a>
        </div>
      </>
    );
  }

  const available = groups.some((group) => group.recipients > 0);
  const deliveryWarning = (
    <>
      {unconfirmed > 1
        ? "Once again, we could not confirm delivery."
        : "Delivery could not be confirmed."}{" "}
      Check with a recipient before sending again.
    </>
  );
  const editor = (
    <div
      className="bg-card space-y-4 rounded-xl border p-4 text-sm"
      ref={section}
      tabIndex={-1}
    >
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
                {messageCount(message.length)}
              </span>
            </div>
            {unconfirmed > 0 ? (
              <p className="text-destructive" key={unconfirmed} role="alert">
                {deliveryWarning}
              </p>
            ) : null}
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
            <span className="block">
              The count can include people with roles set in the notification
              settings.
            </span>
            <span className="block">
              This cannot be undone. People may also get it by email.
            </span>
            {unconfirmed > 0 ? (
              <span className="text-destructive block">{deliveryWarning}</span>
            ) : null}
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
  return (
    <>
      <NoticeHeader dirty={dirty} sending={sending} />
      {editor}
    </>
  );
}
