import type { BudgetDeputyPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { CARD } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, LINK, ReportFrame } from "@/components/report-frame";
import { Choice } from "@/components/tenancies/fields";
import { loadDeputy } from "@/lib/budget/data";
import { when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Budget deputy" };

const NO_NAME = "An account without a name";
const requests = (count: number) =>
  count === 1 ? "1 request" : `${count} requests`;

function Now({ deputy }: Readonly<{ deputy: BudgetDeputyPublic }>) {
  if (!deputy.user_id) return <p>Nobody is named.</p>;
  return (
    <>
      <p className="break-words">
        <span className="font-semibold">{deputy.name ?? NO_NAME}</span>
        {deputy.named_at
          ? `, named ${when(deputy.named_at)} by ${deputy.named_by_name ?? "a former account"}`
          : ""}
      </p>
      {deputy.can_sign ? null : (
        <p className="font-semibold">
          This person cannot sign any more: they left, or lost the role. Name
          somebody else.
        </p>
      )}
    </>
  );
}

/** How many requests wait, and for whom. Numbers only, as FastAPI gives them. */
function Waiting({ deputy }: Readonly<{ deputy: BudgetDeputyPublic }>) {
  const lines = [
    [deputy.can_sign ? deputy.waiting_count : 0, "for this deputy"],
    [
      deputy.waiting_for_other_count,
      "for a deputy named earlier, who can still sign",
    ],
    [
      deputy.waiting_for_nobody_count +
        (deputy.can_sign ? 0 : deputy.waiting_count),
      "until you name somebody who can sign",
    ],
  ] as const;
  const some = lines.filter(([count]) => count > 0);
  return some.length > 0 ? (
    <ul>
      {some.map(([count, whom]) => (
        <li key={whom}>
          {requests(count)} {count === 1 ? "waits" : "wait"} {whom}.
        </li>
      ))}
    </ul>
  ) : (
    <p>No request waits for a deputy.</p>
  );
}

export default async function DeputyPage({
  params,
}: {
  params: Promise<{ org: string }>;
}) {
  const { org } = await params;
  const base = `/${encodeURIComponent(org)}/budget`;
  return (
    <ReportFrame
      load={(token) => loadDeputy(token, org)}
      org={org}
      part="Stores"
      path={`/${org}/budget/deputy`}
      title="budget deputy"
      what="The deputy"
    >
      {({ deputy, people }) => (
        <>
          <a className={LINK} href={base}>
            Budget requests
          </a>
          <h1 className="text-2xl font-semibold">Budget deputy</h1>
          <p className="max-w-xl">
            The deputy takes the last step when the general manager asks for
            something, because nobody decides on their own request.
          </p>
          <Now deputy={deputy} />
          <Waiting deputy={deputy} />
          {people.length > 0 ? (
            <KeptForm
              action={`/api/org${base}/register/deputy`}
              className={`${CARD} max-w-xl`}
              comesBack
            >
              <input
                name="replaces"
                type="hidden"
                value={deputy.user_id ?? ""}
              />
              <input
                name="state_key"
                type="hidden"
                value={deputy.state_key ?? ""}
              />
              <Choice
                hint="People who work here and hold a role that opens budget requests. You cannot name yourself."
                label="New deputy"
                name="user_id"
                options={people.map((one) => [
                  one.user_id,
                  [one.name ?? NO_NAME, one.department_name]
                    .filter(Boolean)
                    .join(", "),
                ])}
              />
              <p>
                The person is told. If you ask for something yourself, a deputy
                you named does not count for it: another administrator has to
                name one.
              </p>
              <button className={BUTTON} type="submit">
                Name the deputy
              </button>
            </KeptForm>
          ) : (
            <p className="max-w-xl">
              There is nobody to choose. A colleague first needs the role
              stores-budget-deputy, which a system administrator gives.
            </p>
          )}
        </>
      )}
    </ReportFrame>
  );
}
