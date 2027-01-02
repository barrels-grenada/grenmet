import type { Metadata } from "next";
import { Fold } from "@/components/fold";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK, ReportFrame } from "@/components/report-frame";
import { Text } from "@/components/tenancies/fields";
import { loadLists } from "@/lib/tenancies/data";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Check lists" };

export default async function ListsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const { org } = await params;
  const { from } = await searchParams;
  const base = `/${encodeURIComponent(org)}/tenancies`;
  return (
    <ReportFrame
      load={(token) => loadLists(token, org)}
      org={org}
      part="Tenants"
      path={`/${org}/tenancies/lists`}
      title="check lists"
      what="The check lists"
    >
      {({ can, lists }) => {
        const source = lists.find(({ id }) => id === from);
        const makes = can.has("tenancies.templates.create");
        return (
          <>
            <a className={LINK} href={base}>
              Tenants
            </a>
            <h1 className="text-2xl font-semibold">Check lists</h1>
            <p>
              What is looked at when a company moves in and when it moves out.
            </p>
            {lists.length === 0 ? <p>There is no list yet.</p> : null}
            <ul className="space-y-3">
              {lists.map((list) => (
                <li key={list.id}>
                  <Fold title={`${list.name} (${list.lines.length})`}>
                    <ul className="list-disc space-y-1 py-3 pl-6">
                      {list.lines.map(({ area, item }) => (
                        <li className="break-words" key={`${area}: ${item}`}>
                          {area}: {item}
                        </li>
                      ))}
                    </ul>
                    {makes ? (
                      <a
                        className={LINK}
                        href={`${base}/lists?from=${encodeURIComponent(list.id)}#new`}
                      >
                        Make a new list from this one
                      </a>
                    ) : null}
                  </Fold>
                </li>
              ))}
            </ul>
            {makes ? (
              <section aria-labelledby="new" className="space-y-3">
                <h2 className="text-lg font-semibold" id="new">
                  Make a list
                </h2>
                <KeptForm
                  action={`/api/org${base}/register/list`}
                  className="max-w-xl"
                  comesBack
                  draftKey={source?.id}
                  key={source?.id ?? ""}
                >
                  <Text label="Name of the list" most={120} name="name" />
                  <label className="block">
                    Items, one on each line
                    <textarea
                      className={`${FIELD} placeholder:text-muted-foreground`}
                      defaultValue={source?.lines
                        .map(({ area, item }) => `${area}: ${item}`)
                        .join("\n")}
                      maxLength={60_000}
                      name="lines"
                      placeholder={"Entrance: Door\nEntrance: Lock"}
                      required
                      rows={10}
                    />
                    <span className="text-muted-foreground">
                      {source ? `From the list “${source.name}”. ` : ""}Write
                      the area, a colon and the item. A list cannot be changed
                      after it is saved.
                    </span>
                  </label>
                  <button className={BUTTON} type="submit">
                    Save the list
                  </button>
                </KeptForm>
              </section>
            ) : null}
          </>
        );
      }}
    </ReportFrame>
  );
}
