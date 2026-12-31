import { randomUUID } from "node:crypto";
import type { TicketKindPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD } from "@/components/report-frame";
import { TicketFrame } from "@/components/tickets/frame";
import { getOptions } from "@/lib/tickets/api";
import { PLACE_MAX, WHAT_MAX } from "@/lib/tickets/inputs";
import { safetyReports } from "@/lib/tickets/load";
import { KINDS } from "@/lib/tickets/words";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Report something" };

/** A safety report is no ticket: it has its own place, readers and rules. */
function Unsafe({ reports }: { reports: { name: string; url: string }[] }) {
  return (
    <div className="border-l-4 pl-4">
      <p className="max-w-prose">
        <strong>Could somebody get hurt?</strong> Do not report that here. Tell
        your supervisor now.
        {reports.length > 0 ? " Then write a safety report." : null}
      </p>
      {reports.map(({ name, url }) => (
        <a
          className="mr-4 inline-flex min-h-11 items-center underline underline-offset-4"
          href={url}
          key={url}
        >
          {reports.length === 1
            ? "Write a safety report"
            : `Write a safety report, ${name}`}
        </a>
      ))}
    </div>
  );
}

function Kinds({ kinds }: { kinds: readonly TicketKindPublic[] }) {
  const open = kinds.filter((kind) => kind.open);
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 font-medium">What is it about?</legend>
      {kinds.map((kind) => {
        const { examples, name, team } = KINDS[kind.kind];
        return (
          <label
            className={`flex min-h-12 items-start gap-3 rounded-md border p-3 ${
              kind.open
                ? "hover:bg-muted has-checked:border-primary has-checked:bg-accent cursor-pointer"
                : "text-muted-foreground"
            }`}
            key={kind.kind}
          >
            <input
              className="accent-primary mt-0.5 size-5 shrink-0"
              defaultChecked={open.length === 1 && kind.open}
              disabled={!kind.open}
              name="kind"
              required
              type="radio"
              value={kind.kind}
            />
            <span>
              <span className="block font-medium">{name}</span>
              <span className="text-muted-foreground block text-sm">
                {kind.open
                  ? `${examples} It goes to: ${team}.`
                  : "Not open yet: nobody looks after these tickets at the moment."}
              </span>
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}

function Report({ kinds }: { kinds: readonly TicketKindPublic[] }) {
  if (!kinds.some(({ open }) => open)) {
    return (
      <p role="alert">
        Tickets cannot be sent yet: nobody looks after them at the moment. Tell
        the person who can help directly.
      </p>
    );
  }
  return (
    <KeptForm
      action="/api/tickets/new"
      className="space-y-5"
      comesBack
      once={randomUUID()}
    >
      <Kinds kinds={kinds} />
      <label className="block font-medium">
        Where is it?
        <input
          autoComplete="off"
          className={`${FIELD} font-normal`}
          maxLength={PLACE_MAX}
          minLength={2}
          name="place"
          placeholder="Check-in, desk 3"
          required
        />
      </label>
      <label className="block font-medium">
        What is wrong?
        <textarea
          aria-describedby="what-hint"
          className={`${FIELD} font-normal`}
          maxLength={WHAT_MAX}
          minLength={3}
          name="what"
          required
          rows={4}
        />
      </label>
      <p className="text-muted-foreground text-sm" id="what-hint">
        One sentence is enough. Leave passwords and private details out: the
        whole team reads it, with your name.
      </p>
      <button className={`${BUTTON} w-full sm:w-auto`} type="submit">
        Send
      </button>
    </KeptForm>
  );
}

export default function NewTicketPage() {
  return TicketFrame({
    path: "/tickets/new",
    read: (token) => Promise.all([getOptions(token), safetyReports(token)]),
    children: ([{ kinds }, reports]) => (
      <div className="max-w-2xl space-y-6">
        <h1 className="text-2xl font-semibold">Report something</h1>
        <Unsafe reports={reports} />
        <Report kinds={kinds} />
      </div>
    ),
  });
}
