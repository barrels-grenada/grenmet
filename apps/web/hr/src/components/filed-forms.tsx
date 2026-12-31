import type { RequestStatus } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Route } from "next";
import Link from "next/link";
import { DoneMessage } from "@/components/done-message";
import { PageLinks } from "@/components/page-links";
import { grenadaDay } from "@/lib/approval-time";
import type { FiledKind } from "@/lib/filed-form-shared";
import {
  canChangeForm,
  FILED_KINDS,
  formDone,
  formStatus,
} from "@/lib/filed-form-shared";
import { FORMS_PAGE_SIZE } from "@/lib/hr-filed-forms";
import type { HrLoad } from "@/lib/hr-load";
import { formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith } from "@/lib/page-query";

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4";

export interface FiledForm {
  details: string[];
  id: string;
  /** Its author is looking, so an unsent or returned one can be finished. */
  own: boolean;
  returned_reason?: string | null;
  signed_document_id?: string | null;
  status: RequestStatus;
  submitted_at?: string | null;
  title: string;
}

/** The links at the top of a list of forms. */
export function FiledFormsLinks({
  kind,
  orgSlug,
}: {
  kind: FiledKind;
  orgSlug: string;
}) {
  return (
    <div className="flex flex-wrap gap-x-6">
      <Link
        className={LINK_CLASS}
        href={`/${orgSlug}/forms/${kind}/new` as Route}
      >
        {FILED_KINDS[kind].make}
      </Link>
      <Link className={LINK_CLASS} href={`/${orgSlug}/forms` as Route}>
        Back to HR forms
      </Link>
    </div>
  );
}

/** The forms of one kind that the person may see, a page at a time. */
export function FiledForms({
  done,
  kind,
  load,
  orgSlug,
  page,
}: {
  done: QueryValue;
  kind: FiledKind;
  load: HrLoad<{ count: number; forms: FiledForm[] }>;
  orgSlug: string;
  page: number;
}) {
  const { list, noun } = FILED_KINDS[kind];
  const notice = formDone(first(done), noun);
  const path = `/${orgSlug}/forms/${kind}`;
  return (
    <>
      {notice ? <DoneMessage>{notice}</DoneMessage> : null}
      {load.ok ? (
        <>
          {load.value.count === 0 ? (
            <p className="text-muted-foreground">Nothing here yet.</p>
          ) : null}
          {load.value.forms.length > 0 ? (
            <ul aria-label={list} className="divide-y rounded-lg border">
              {load.value.forms.map((form) => (
                <FiledItem
                  form={form}
                  key={form.id}
                  orgSlug={orgSlug}
                  path={path}
                />
              ))}
            </ul>
          ) : null}
          <PageLinks
            hrefFor={(next) => hrefWith(path, { page: String(next) })}
            label="Pages"
            page={page}
            pages={Math.ceil(load.value.count / FORMS_PAGE_SIZE)}
          />
        </>
      ) : (
        <LoadProblem reason={load.reason} />
      )}
    </>
  );
}

function LoadProblem({ reason }: { reason: "not-granted" | "unavailable" }) {
  return reason === "not-granted" ? (
    <p className="text-muted-foreground">
      You may not see these forms in this organisation.
    </p>
  ) : (
    <p className="text-muted-foreground" role="alert">
      We could not load this list just now. Refresh the page to try again.
    </p>
  );
}

function FiledItem({
  form,
  orgSlug,
  path,
}: {
  form: FiledForm;
  orgSlug: string;
  path: string;
}) {
  const status = formStatus(form.status);
  return (
    <li className="space-y-1 px-4 py-3 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 font-medium wrap-anywhere">{form.title}</p>
        <Badge variant={status.variant}>{status.label}</Badge>
      </div>
      {form.details.map((line) => (
        <p className="wrap-anywhere" key={line}>
          {line}
        </p>
      ))}
      {form.submitted_at ? (
        <p className="text-muted-foreground">
          Sent on {formatRecordDate(grenadaDay(form.submitted_at))}
        </p>
      ) : null}
      {form.status === "RETURNED" && form.returned_reason ? (
        <p className="wrap-anywhere">Reason returned: {form.returned_reason}</p>
      ) : null}
      <div className="flex flex-wrap gap-x-6">
        {form.own && canChangeForm(form.status) ? (
          <Link
            aria-label={`Finish and send: ${form.title}`}
            className={LINK_CLASS}
            href={`${path}/${form.id}` as Route}
          >
            Finish and send
          </Link>
        ) : null}
        {form.signed_document_id ? (
          <a
            aria-label={`Signed copy (PDF): ${form.title}`}
            className={LINK_CLASS}
            href={`/${orgSlug}/me/signed-documents/${form.signed_document_id}/pdf`}
          >
            Signed copy (PDF)
          </a>
        ) : null}
      </div>
    </li>
  );
}
