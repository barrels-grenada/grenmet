import type {
  EmployeeDocumentListPublic,
  EmployeeDocumentPublic,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import type { Route } from "next";
import Link from "next/link";
import { DoneMessage } from "@/components/done-message";
import { ExpiryBadge } from "@/components/expiry-badge";
import { PageLinks } from "@/components/page-links";
import { SELECT_CLASS } from "@/components/setup-field";
import {
  DOCUMENT_CATEGORIES,
  DOCUMENT_PAGE_SIZE,
  documentsPath,
  EXPIRY_LABELS,
  pickCategory,
  pickExpiry,
} from "@/lib/document-shared";
import type { HrLoad } from "@/lib/hr-load";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, pickPage } from "@/lib/page-query";
import { expiryState, grenadaToday } from "@/lib/parking-expiry";

const LINK_CLASS =
  "inline-flex min-h-11 items-center font-medium underline underline-offset-4";

/** Fixed wording for `?done=`; anything else in the address is ignored. */
const DONE: Record<string, string> = {
  archived: "Document archived.",
  saved: "Details saved.",
  uploaded: "Document uploaded.",
};

export type DocumentSearch = Partial<
  Record<"archived" | "category" | "done" | "expiry" | "page", QueryValue>
>;

/** The filters in the address; an unknown value counts as none. */
export function readDocumentSearch(search: DocumentSearch) {
  const done = first(search.done);
  return {
    archived: first(search.archived) === "on",
    category: pickCategory(first(search.category)),
    done: done && Object.hasOwn(DONE, done) ? DONE[done] : undefined,
    expiry: pickExpiry(first(search.expiry)),
    page: pickPage(search.page),
  };
}

export type DocumentFilters = ReturnType<typeof readDocumentSearch>;

/** The documents of one person: their own (`userId` null), or somebody else's for HR. */
export function DocumentList({
  filters,
  load,
  orgSlug,
  userId,
}: {
  filters: DocumentFilters;
  load: HrLoad<EmployeeDocumentListPublic>;
  orgSlug: string;
  userId: string | null;
}) {
  const path = documentsPath(orgSlug, userId);
  const { archived, category, done, expiry, page } = filters;
  if (!load.ok) {
    return (
      <p className="text-muted-foreground" role="alert">
        {load.reason === "unavailable"
          ? "We could not load the documents just now. Refresh the page to try again."
          : "You cannot see these documents."}
      </p>
    );
  }
  const today = grenadaToday();
  const { can_upload: canUpload, count, data } = load.value;
  const documents = data.filter(
    (document) =>
      !expiry ||
      (!document.archived_at &&
        expiryState(document.expiry_date, today) === expiry)
  );
  const filtered = Boolean(archived || category || expiry);
  return (
    <section aria-labelledby="documents-heading" className="space-y-4">
      {done ? <DoneMessage>{done}</DoneMessage> : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold" id="documents-heading">
          Documents on file
        </h2>
        {canUpload ? (
          <Link className={LINK_CLASS} href={`${path}/new` as Route}>
            Upload a document
          </Link>
        ) : null}
      </div>
      <p className="text-muted-foreground max-w-xl text-sm">
        A document here is only stored. It does not mean that a certificate was
        checked.
      </p>
      <Filters filters={filters} />
      {documents.length === 0 && (page === 1 || data.length > 0) ? (
        <p className="text-muted-foreground">
          {filtered ? "No documents match this choice." : "No documents yet."}
        </p>
      ) : null}
      {documents.length > 0 ? (
        <ul
          aria-label="Documents"
          className="divide-border divide-y rounded-lg border"
        >
          {documents.map((document) => (
            <DocumentRow
              document={document}
              key={document.id}
              path={path}
              today={today}
            />
          ))}
        </ul>
      ) : null}
      <PageLinks
        hrefFor={(next) =>
          hrefWith(path, {
            archived: archived ? "on" : undefined,
            category,
            expiry,
            page: String(next),
          })
        }
        label="Document pages"
        page={page}
        pages={Math.ceil(count / DOCUMENT_PAGE_SIZE)}
      />
    </section>
  );
}

function Filters({ filters }: { filters: DocumentFilters }) {
  const { archived, category, expiry } = filters;
  return (
    <form
      aria-label="Choose documents"
      className="flex flex-wrap items-end gap-3 text-sm"
      // A new choice after a link must show in the boxes.
      key={`${category}-${expiry}-${archived}`}
      method="get"
    >
      <label className="space-y-1" htmlFor="document-category">
        <span>Kind</span>
        <select
          className={SELECT_CLASS}
          defaultValue={category ?? ""}
          id="document-category"
          name="category"
        >
          <option value="">All kinds</option>
          {DOCUMENT_CATEGORIES.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      <label className="space-y-1" htmlFor="document-expiry">
        <span>Expiry, on this page</span>
        <select
          className={SELECT_CLASS}
          defaultValue={expiry ?? ""}
          id="document-expiry"
          name="expiry"
        >
          <option value="">Any</option>
          {Object.entries(EXPIRY_LABELS).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label
        className="flex min-h-11 items-center gap-2"
        htmlFor="document-archived"
      >
        <input
          defaultChecked={archived}
          id="document-archived"
          name="archived"
          type="checkbox"
        />
        Archived too
      </label>
      <Button className="min-h-11" type="submit" variant="outline">
        Show
      </Button>
    </form>
  );
}

function DocumentRow({
  document,
  path,
  today,
}: {
  document: EmployeeDocumentPublic;
  path: string;
  today: string;
}) {
  return (
    <li className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="min-w-0 space-y-1">
        <p className="font-medium break-words">{document.title}</p>
        <p className="text-muted-foreground break-words">
          {codeLabel(document.category)}
          {document.expiry_date
            ? ` · expires ${formatRecordDate(document.expiry_date)}`
            : ""}
          {" · "}
          {document.original_filename}, {fileSize(document.size_bytes)}
        </p>
        {document.description ? (
          <p className="break-words">{document.description}</p>
        ) : null}
        {document.archived_at ? (
          <Badge variant="solid-light">Archived</Badge>
        ) : (
          <ExpiryBadge date={document.expiry_date} today={today} />
        )}
      </div>
      <div className="flex shrink-0 gap-4">
        {document.can_manage && !document.archived_at ? (
          <Link
            aria-label={`Change ${document.title}`}
            className={LINK_CLASS}
            href={`${path}/${document.id}` as Route}
          >
            Change
          </Link>
        ) : null}
        {/* A plain link to a route handler: a redirect to storage, not a page. */}
        <a
          aria-label={`Download ${document.title}`}
          className={LINK_CLASS}
          href={`${path}/${document.id}/download`}
        >
          Download
        </a>
      </div>
    </li>
  );
}

const KILOBYTE = 1024;

function fileSize(bytes: number): string {
  const kilobytes = Math.ceil(bytes / KILOBYTE);
  return kilobytes < KILOBYTE
    ? `${kilobytes} KB`
    : `${(bytes / KILOBYTE / KILOBYTE).toFixed(1)} MB`;
}
