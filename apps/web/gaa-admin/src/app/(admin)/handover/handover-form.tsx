"use client";

import type {
  HandoverHeading,
  HandoverItem,
  HandoverItemKind,
  HandoverItemState,
  HandoverLine,
  HandoverNote,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@barrelsgd/ui/components/ui/field";
import { Input } from "@barrelsgd/ui/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { useNamedAction } from "@/lib/page-account-client";
import { HEADINGS } from "@/lib/shift/handover";
import { refill, writeHandover } from "./actions";
import { FilledLines, ItemText } from "./handover-view";
import { NO_ANSWER } from "./no-answer";

export interface HandoverFormProps {
  /** The faults and actions that need an answer. */
  carried: HandoverItem[];
  /** True to replace the newest handover instead of following it. */
  correction: boolean;
  lines: HandoverLine[];
  notes: HandoverNote[];
  /** True when something is typed, false when it is saved. */
  onTyped: (typed: boolean) => void;
  previousId: string | null;
  /** How many removals the handover to correct had when it was read. */
  previousRemovals: number;
  /** When the server filled in the lines. */
  readAt: string;
  shift: {
    code: string;
    from: string;
    owesFrom: string;
    title: string;
    to: string;
  };
}

interface CarriedAnswer {
  /** Empty until a person says what became of it. */
  state: HandoverItemState | "";
  update: string;
}

interface NewItem {
  id: number;
  kind: HandoverItemKind;
  text: string;
  told: string;
}

const LISTS: Record<
  HandoverItemKind,
  { add: string; label: string; title: string }
> = {
  action: { add: "Add an action", label: "What to do", title: "New action" },
  fault: {
    add: "Add a fault",
    label: "What is wrong, and with what",
    title: "New fault",
  },
};

/** Older lines are filled in again before anybody signs them. */
const FRESH_MS = 10 * 60_000;
const REFILLED =
  "The filled-in lines were more than ten minutes old, so they were filled in again. Look through them, then sign.";
const NOT_REFILLED =
  "The filled-in lines are more than ten minutes old and could not be filled in again. Your text is still here. Try again.";

/**
 * The outgoing person's part. The system's lines are shown and cannot be
 * edited here; a person adds notes, faults and actions, and signs.
 */
export function HandoverForm({
  carried,
  correction,
  lines: filled,
  notes: written,
  onTyped,
  previousId,
  previousRemovals,
  readAt: filledAt,
  shift,
}: HandoverFormProps) {
  const router = useRouter();
  const [lines, setLines] = useState(filled);
  // The earlier one: "Back" can show an old page as new, and the clock of this
  // computer may differ from the server's.
  const [readAt, setReadAt] = useState(() =>
    Math.min(Date.now(), Date.parse(filledAt))
  );
  // Like the notes, as they were when the form opened: a later refresh changes neither.
  const [seen] = useState({ previousId, previousRemovals });
  const [notes, setNotes] = useState<Partial<Record<HandoverHeading, string>>>(
    () => Object.fromEntries(written.map((note) => [note.heading, note.text]))
  );
  // A correction starts from what was answered; otherwise each one is asked.
  const [answers, setAnswers] = useState<Record<string, CarriedAnswer>>(() =>
    correction
      ? Object.fromEntries(
          carried.map(({ key, state }) => [key, { state, update: "" }])
        )
      : {}
  );
  const [items, setItems] = useState<NewItem[]>([]);
  const [nextId, setNextId] = useState(0);
  const [dirty, setTyped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const named = useNamedAction();

  useEffect(() => {
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  function setDirty(typed: boolean) {
    setTyped(typed);
    onTyped(typed);
  }

  function answer(key: string, change: Partial<CarriedAnswer>) {
    setDirty(true);
    setAnswers((all) => ({
      ...all,
      [key]: { state: "", update: "", ...all[key], ...change },
    }));
  }

  function change(id: number, values: Partial<NewItem>) {
    setDirty(true);
    setItems((all) =>
      all.map((item) => (item.id === id ? { ...item, ...values } : item))
    );
  }

  function add(kind: HandoverItemKind) {
    setDirty(true);
    setItems((all) => [...all, { id: nextId, kind, text: "", told: "" }]);
    setNextId((id) => id + 1);
  }

  function submit() {
    const answered = carried.flatMap(({ key }) => {
      const given = answers[key];
      return given?.state
        ? [{ key, state: given.state, update: given.update.trim() || null }]
        : [];
    });
    if (answered.length < carried.length) {
      setError("Choose open or closed for every fault and action.");
      return;
    }
    if (items.some((item) => !item.text.trim())) {
      setError("Fill in each new fault and action, or remove it.");
      return;
    }
    // A correction keeps the lines as they were signed.
    if (!correction && Date.now() - readAt > FRESH_MS) {
      start(async () => {
        const fresh = await named(
          async (account) =>
            (await refill(account, shift)) ?? { error: NOT_REFILLED }
        ).catch(() => ({ error: NOT_REFILLED }));
        if ("error" in fresh) {
          setError(fresh.error);
          return;
        }
        setLines(fresh.lines);
        setReadAt(Date.now());
        setError(REFILLED);
      });
      return;
    }
    setError(null);
    start(async () => {
      const outcome = await named((account) =>
        writeHandover(account, {
          carried: answered,
          correction,
          lines,
          new_items: items.map(({ kind, text, told }) => ({
            kind,
            text: text.trim(),
            told: told.trim() || null,
          })),
          notes: HEADINGS.flatMap(({ key }) => {
            const text = notes[key]?.trim();
            return text ? [{ heading: key, text }] : [];
          }),
          period_from: shift.from,
          period_to: shift.to,
          previous_id: seen.previousId,
          previous_removals: seen.previousRemovals,
          shift_code: shift.code,
          shift_title: shift.title,
        })
      ).catch(() => NO_ANSWER);
      if ("error" in outcome) {
        setError(outcome.error);
        return;
      }
      setDirty(false);
      if (correction) router.replace("/handover");
    });
  }

  return (
    <form
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <section className="space-y-3">
        <h3 className="text-sm font-medium">Faults and actions</h3>
        <p className="text-muted-foreground text-xs">
          Here and in the notes, write roles and not names.
        </p>
        {carried.length === 0 && items.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            None were left open by the last handover.
          </p>
        ) : null}
        <ul className="space-y-3">
          {carried.map((item) => (
            <li
              className="flex flex-wrap items-start gap-3 rounded-lg border p-3"
              key={item.key}
            >
              <ItemText item={item} />
              <NativeSelect
                aria-label={`Is it still open: ${item.text}`}
                className="[&_select]:h-11"
                onChange={(event) =>
                  answer(item.key, {
                    state: event.target.value as CarriedAnswer["state"],
                  })
                }
                value={answers[item.key]?.state ?? ""}
              >
                <NativeSelectOption value="">Choose…</NativeSelectOption>
                <NativeSelectOption value="open">Still open</NativeSelectOption>
                <NativeSelectOption value="closed">Closed</NativeSelectOption>
              </NativeSelect>
              <Input
                aria-label={`What changed: ${item.text}`}
                className="h-11 basis-full"
                maxLength={500}
                onChange={(event) =>
                  answer(item.key, { update: event.target.value })
                }
                placeholder="What changed (optional)"
                value={answers[item.key]?.update ?? ""}
              />
            </li>
          ))}
          {items.map((item) => {
            const { label, title } = LISTS[item.kind];
            const id = `handover-item-${item.id}`;
            return (
              <li className="space-y-3 rounded-lg border p-3" key={item.id}>
                <div className="flex items-center justify-between gap-3">
                  <h4 className="text-sm font-medium">{title}</h4>
                  <Button
                    className="min-h-11"
                    onClick={() =>
                      setItems((all) => all.filter((one) => one.id !== item.id))
                    }
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    Remove
                  </Button>
                </div>
                <Field>
                  <FieldLabel htmlFor={id}>{label}</FieldLabel>
                  <Input
                    className="h-11"
                    id={id}
                    maxLength={500}
                    onChange={(event) =>
                      change(item.id, { text: event.target.value })
                    }
                    value={item.text}
                  />
                </Field>
                <Field>
                  <FieldLabel htmlFor={`${id}-told`}>
                    Who was told (optional)
                  </FieldLabel>
                  <Input
                    className="h-11"
                    id={`${id}-told`}
                    maxLength={120}
                    onChange={(event) =>
                      change(item.id, { told: event.target.value })
                    }
                    value={item.told}
                  />
                  <FieldDescription>
                    Write the role, not the name.
                  </FieldDescription>
                </Field>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap gap-2">
          {(["fault", "action"] as const).map((kind) => (
            <Button
              className="min-h-11"
              key={kind}
              onClick={() => add(kind)}
              size="sm"
              type="button"
              variant="outline"
            >
              {LISTS[kind].add}
            </Button>
          ))}
        </div>
      </section>

      {HEADINGS.map(({ hint, key, title }) => {
        const id = `handover-note-${key}`;
        return (
          <section className="space-y-2" key={key}>
            <h3 className="text-sm font-medium">{title}</h3>
            <FilledLines lines={lines.filter((line) => line.heading === key)} />
            <Field>
              <FieldLabel className="sr-only" htmlFor={id}>
                {title}: your note (optional)
              </FieldLabel>
              <Textarea
                aria-describedby={`${id}-hint`}
                id={id}
                maxLength={2000}
                onChange={(event) => {
                  setDirty(true);
                  setNotes((all) => ({ ...all, [key]: event.target.value }));
                }}
                rows={2}
                value={notes[key] ?? ""}
              />
              <FieldDescription id={`${id}-hint`}>
                {hint} Optional.
              </FieldDescription>
            </Field>
          </section>
        );
      })}

      <div className="space-y-3 border-t pt-4">
        <p className="text-muted-foreground text-sm">
          The system filled in the lines with a source. Look through them before
          you sign. A signed handover cannot be edited; you can correct it with
          a new one, and the first one stays readable. Everybody who can open
          this page reads both.
        </p>
        {error ? <FieldError>{error}</FieldError> : null}
        <Button className="min-h-11" disabled={pending} type="submit">
          {pending ? "Signing…" : "Sign and hand over"}
        </Button>
      </div>
    </form>
  );
}
