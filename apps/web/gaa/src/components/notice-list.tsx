import { FormattedDate } from "@/components/formatted-date";
import { MdxContent } from "@/components/mdx-content";
import { NoticeStatus } from "@/components/notice-status";
import type { Notice } from "@/lib/content";

export type NoticeItem = Pick<
  Notice,
  | "body"
  | "closes"
  | "closesTime"
  | "content"
  | "document"
  | "kind"
  | "opens"
  | "reference"
  | "slug"
  | "summary"
  | "title"
>;

function Fact({
  label,
  children,
}: {
  readonly label: string;
  readonly children: React.ReactNode;
}) {
  return (
    <div>
      <dt className="text-gaa-muted text-sm">{label}</dt>
      <dd className="font-medium break-words">{children}</dd>
    </div>
  );
}

export function NoticeList({
  notices,
  contactEmail,
}: {
  readonly notices: readonly NoticeItem[];
  readonly contactEmail: string;
}) {
  if (notices.length === 0) {
    return (
      <div className="bg-gaa-mist rounded-xl p-6 sm:p-8">
        <h2 className="font-display text-gaa-navy text-xl font-bold">
          There are no tenders or notices on this website at the moment
        </h2>
        <p className="mt-3 max-w-prose leading-relaxed">
          New ones appear here with their opening and closing dates. For
          questions about doing business with the Authority, email{" "}
          <a
            className="text-gaa-navy font-medium underline underline-offset-4"
            href={`mailto:${contactEmail}`}
          >
            {contactEmail}
          </a>
          .
        </p>
      </div>
    );
  }
  return (
    <ul className="divide-gaa-rule divide-y">
      {notices.map((notice) => (
        <li
          className="grid gap-x-12 gap-y-5 py-8 first:pt-0 last:pb-0 lg:grid-cols-[2fr_1fr]"
          id={notice.slug}
          key={notice.slug}
        >
          <div className="min-w-0">
            <p className="text-gaa-muted text-sm">
              {notice.kind === "tender" ? "Tender" : "Notice"}
            </p>
            <h2 className="font-display text-gaa-navy mt-1 text-xl leading-snug font-bold break-words">
              {notice.title}
            </h2>
            <p className="mt-2 max-w-prose leading-relaxed">{notice.summary}</p>
            {notice.content.trim() ? (
              <div className="mt-4">
                <MdxContent code={notice.body} />
              </div>
            ) : null}
            {notice.document ? (
              <a
                className="text-gaa-sea mt-3 inline-flex min-h-11 items-center font-medium underline underline-offset-4"
                href={notice.document}
              >
                Download the document
                <span className="sr-only"> for {notice.title}</span>
              </a>
            ) : null}
          </div>
          <div className="space-y-3">
            <NoticeStatus
              closes={notice.closes}
              closesTime={notice.closesTime}
              opens={notice.opens}
            />
            <dl className="grid grid-cols-2 gap-4 lg:grid-cols-1">
              <Fact label="Opens">
                <FormattedDate date={notice.opens} />
              </Fact>
              {notice.closes ? (
                <Fact label="Closes">
                  <FormattedDate date={notice.closes} />
                  {notice.closesTime ? `, ${notice.closesTime}` : null}
                </Fact>
              ) : null}
              {notice.reference ? (
                <Fact label="Reference">{notice.reference}</Fact>
              ) : null}
            </dl>
          </div>
        </li>
      ))}
    </ul>
  );
}
