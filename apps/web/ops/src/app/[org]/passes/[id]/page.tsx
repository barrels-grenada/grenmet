import type { AccessPassPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { PassState } from "@/components/passes/pass-state";
import { PassSteps } from "@/components/passes/pass-steps";
import { LINK, ReportFrame } from "@/components/report-frame";
import { loadPass } from "@/lib/passes/data";
import { ACTION_WORDS } from "@/lib/passes/words";
import { when } from "@/lib/report-format";

export const dynamic = "force-dynamic";

// No name and no number in the browser's title.
export const metadata: Metadata = { title: "Pass" };

function Facts({ pass }: { pass: AccessPassPublic }) {
  const facts: [string, string | null][] = [
    ["Asks for", ACTION_WORDS[pass.action]],
    ["Company", pass.company],
    ["Phone", pass.phone],
    ["Note", pass.note],
    ["Applied", when(pass.created_at)],
    [
      "Agreed to the conditions",
      `${when(pass.agreed_at)}, version ${pass.conditions_version}`,
    ],
    ["Issued", pass.issued_at ? when(pass.issued_at) : null],
  ];
  return (
    <dl className="grid max-w-xl gap-x-6 gap-y-2 sm:grid-cols-[auto_1fr]">
      {facts.map(([label, value]) =>
        value ? (
          <div className="contents" key={label}>
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 whitespace-pre-wrap">{value}</dd>
          </div>
        ) : null
      )}
    </dl>
  );
}

/** Who applied: the desk compares the typed name with the account and the person. */
function Account({ pass }: { pass: AccessPassPublic }) {
  if (pass.account_name === pass.applicant_name) return null;
  return (
    <p>
      {pass.account_name
        ? `Sent from the account of ${pass.account_name}. Compare the two names.`
        : "The account that sent this shows no name. Ask for an identity card."}
    </p>
  );
}

export default async function PassPage({
  params,
}: {
  params: Promise<{ id: string; org: string }>;
}) {
  const { id, org } = await params;
  const base = `/${encodeURIComponent(org)}/passes`;
  return (
    <ReportFrame
      load={(token) => loadPass(token, org, id)}
      org={org}
      part="Passes"
      path={`/${org}/passes/${id}`}
      title="pass"
      what="The passes of other people"
      words={{
        "pass-return-card": {
          forbidden:
            "The return was refused. Ask another desk officer to record it.",
        },
      }}
    >
      {({ can, level, pass, previous }) => (
        <>
          <a className={LINK} href={base}>
            Passes
          </a>
          <h1 className="text-2xl font-semibold break-words">
            {pass.holder_deleted ? "Card return" : pass.applicant_name}
          </h1>
          <PassState pass={pass} />
          {pass.holder_deleted ? (
            <p>The holder’s account was deleted.</p>
          ) : (
            <>
              <Account pass={pass} />
              <Facts pass={pass} />
              {pass.second_allowed ? (
                <p>A second valid pass was allowed for this person.</p>
              ) : null}
            </>
          )}
          {previous ? (
            <section
              aria-label="The pass before this one"
              className="space-y-2"
            >
              <h2 className="text-lg font-semibold">
                The pass before this one
              </h2>
              <PassState pass={previous} />
              <a
                className={LINK}
                href={`${base}/${encodeURIComponent(previous.id)}`}
              >
                Open it
              </a>
            </section>
          ) : null}
          <PassSteps
            api={`/api/org${base}/${encodeURIComponent(id)}`}
            can={can}
            level={level}
            pass={pass}
            previous={previous}
          />
        </>
      )}
    </ReportFrame>
  );
}
