import type { TrainingMatrixPerson } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import { PersonTraining } from "@/components/training-matrix";
import {
  loadTrainingMatrix,
  loadTrainingRecords,
  TRAINING_PAGE_SIZE,
} from "@/lib/hr-training";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { hrefWith, pickPage } from "@/lib/page-query";
import { reminderWords } from "@/lib/training-status";

export const metadata: Metadata = {
  title: "My training",
};

export const dynamic = "force-dynamic";

interface MyTrainingProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ page?: QueryValue }>;
}

/** The person's own required training and history at `/<orgSlug>/me/training`. */
export default async function MyTrainingPage({
  params,
  searchParams,
}: MyTrainingProps) {
  const { orgSlug } = await params;
  const page = pickPage((await searchParams).page);
  const gate = await openMyScreen(orgSlug, "me/training");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadTrainingMatrix(accessToken, organisation.id, {
    ownOnly: true,
  });
  const me = load.ok ? load.value.data[0] : undefined;

  return (
    <OrganisationPage>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My training"
      >
        {load.ok ? (
          <p className="text-muted-foreground text-sm">
            {reminderWords(load.value.reminder_days)}
          </p>
        ) : null}
      </MyScreenHeader>
      {load.ok ? null : (
        <p className="text-muted-foreground" role="alert">
          We could not load your training just now. Refresh the page to try
          again.
        </p>
      )}
      {load.ok && !me ? (
        <p className="text-muted-foreground">
          You have no current employment record in this organisation.
        </p>
      ) : null}
      {load.ok && me ? (
        <>
          <section aria-labelledby="needed-heading" className="space-y-3">
            <h2 className="text-lg font-semibold" id="needed-heading">
              Training I need
            </h2>
            <PersonTraining cells={me.cells} courses={load.value.courses} />
          </section>
          <History
            accessToken={accessToken}
            organisationId={organisation.id}
            page={page}
            path={`/${organisation.slug}/me/training`}
            person={me}
          />
        </>
      ) : null}
    </OrganisationPage>
  );
}

async function History({
  accessToken,
  organisationId,
  page,
  path,
  person,
}: {
  accessToken: string;
  organisationId: string;
  page: number;
  path: string;
  person: TrainingMatrixPerson;
}) {
  const records = await loadTrainingRecords(
    accessToken,
    organisationId,
    person.user_id,
    false,
    { page, size: TRAINING_PAGE_SIZE }
  );
  return (
    <section aria-labelledby="history-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="history-heading">
        Training I have done
      </h2>
      {records.ok ? null : (
        <p className="text-muted-foreground" role="alert">
          We could not load your training history just now. Refresh the page to
          try again.
        </p>
      )}
      {records.ok && records.value.count === 0 ? (
        <p className="text-muted-foreground">
          HR has not recorded any training for you yet.
        </p>
      ) : null}
      {records.ok && records.value.data.length > 0 ? (
        <ul className="divide-border divide-y rounded-lg border">
          {records.value.data.map((record) => (
            <li className="space-y-0.5 px-4 py-3 text-sm" key={record.id}>
              <p className="font-medium break-words">{record.course_name}</p>
              <p className="text-muted-foreground">
                {record.provider} · {formatRecordDate(record.completed_on)} ·{" "}
                {codeLabel(record.result)}
                {record.expires_on
                  ? ` · until ${formatRecordDate(record.expires_on)}`
                  : ""}
              </p>
            </li>
          ))}
        </ul>
      ) : null}
      {records.ok ? (
        <PageLinks
          hrefFor={(next) => hrefWith(path, { page: String(next) })}
          label="History pages"
          page={page}
          pages={Math.ceil(records.value.count / TRAINING_PAGE_SIZE)}
        />
      ) : null}
    </section>
  );
}
