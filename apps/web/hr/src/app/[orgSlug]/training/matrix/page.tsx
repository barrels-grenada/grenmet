import type { TrainingMatrixPublic } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { WideOrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import { SELECT_CLASS } from "@/components/setup-field";
import { TrainingMatrix } from "@/components/training-matrix";
import { TrainingTabs } from "@/components/training-tabs";
import { loadTrainingMatrix, MATRIX_PAGE_SIZE } from "@/lib/hr-training";
import { lessonsOn } from "@/lib/lessons-switch";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, pickPage } from "@/lib/page-query";

export const metadata: Metadata = {
  title: "Who needs what training",
};

export const dynamic = "force-dynamic";

interface MatrixProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{
    action?: QueryValue;
    department?: QueryValue;
    page?: QueryValue;
    search?: QueryValue;
  }>;
}

/**
 * The training matrix at `/<orgSlug>/training/matrix`. FastAPI decides whose
 * rows are in it: HR the organisation, a manager the department, everybody
 * else only their own.
 */
export default async function TrainingMatrixPage({
  params,
  searchParams,
}: MatrixProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "training/matrix");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const filters = {
    departmentId: (first(query.department) ?? "").slice(0, 100),
    needsAction: first(query.action) === "1",
    page: pickPage(query.page),
    search: (first(query.search) ?? "").trim().slice(0, 100),
  };
  const load = await loadTrainingMatrix(accessToken, organisation.id, filters);
  const path = `/${organisation.slug}/training/matrix`;

  return (
    <WideOrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Who needs what training"
      >
        <p className="text-muted-foreground text-sm">
          Everybody employed now, against the training their department or
          position needs. Training ends soon when 60 days or fewer are left.
        </p>
      </MyScreenHeader>
      <TrainingTabs
        current="matrix"
        lessons={await lessonsOn()}
        orgSlug={organisation.slug}
      />
      {load.ok ? (
        <>
          <Totals totals={load.value.totals} />
          <Filters filters={filters} matrix={load.value} path={path} />
          <Result
            filtered={Boolean(
              filters.departmentId || filters.search || filters.needsAction
            )}
            matrix={load.value}
            path={path}
            slug={organisation.slug}
          />
          <PageLinks
            hrefFor={(page) =>
              hrefWith(path, {
                action: filters.needsAction ? "1" : undefined,
                department: filters.departmentId,
                page: String(page),
                search: filters.search,
              })
            }
            label="Matrix pages"
            page={filters.page}
            pages={Math.ceil(load.value.count / MATRIX_PAGE_SIZE)}
          />
        </>
      ) : (
        <p className="text-muted-foreground" role="alert">
          {load.reason === "not-granted"
            ? "You cannot see training in this organisation."
            : "We could not load the training matrix just now. Refresh the page to try again."}
        </p>
      )}
    </WideOrganisationPage>
  );
}

function Totals({ totals }: { totals: TrainingMatrixPublic["totals"] }) {
  const items = [
    { label: "Missing", value: totals.missing },
    { label: "Ended", value: totals.ended },
    { label: "Ends soon", value: totals.ends_soon },
    { label: "Valid", value: totals.valid },
  ];
  return (
    <dl className="grid grid-cols-2 gap-4 sm:flex sm:gap-10">
      {items.map((item) => (
        <div className="flex flex-col-reverse" key={item.label}>
          <dt className="text-muted-foreground text-sm">{item.label}</dt>
          <dd className="text-2xl font-semibold tabular-nums">{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Filters({
  filters,
  matrix,
  path,
}: {
  filters: { departmentId: string; needsAction: boolean; search: string };
  matrix: TrainingMatrixPublic;
  path: string;
}) {
  // Somebody who sees only their own row has nothing to filter.
  if (matrix.departments.length === 0) {
    return null;
  }
  return (
    <form
      action={path}
      className="grid gap-4 sm:flex sm:flex-wrap sm:items-end"
      method="get"
    >
      <label className="space-y-1 text-sm" htmlFor="matrix-search">
        <span>Employee</span>
        <Input
          className="min-h-11"
          defaultValue={filters.search}
          id="matrix-search"
          maxLength={100}
          name="search"
          placeholder="Search by name"
        />
      </label>
      {matrix.departments.length > 1 ? (
        <label className="space-y-1 text-sm" htmlFor="matrix-department">
          <span>Department</span>
          <select
            className={SELECT_CLASS}
            defaultValue={filters.departmentId}
            id="matrix-department"
            name="department"
          >
            <option value="">All departments</option>
            {matrix.departments.map((department) => (
              <option key={department.id} value={department.id}>
                {department.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <NeedsAction checked={filters.needsAction} />
      <Button className="min-h-11" type="submit">
        Show
      </Button>
    </form>
  );
}

function NeedsAction({ checked }: { checked: boolean }) {
  return (
    <label className="flex min-h-11 items-center gap-2 text-sm">
      <input defaultChecked={checked} name="action" type="checkbox" value="1" />
      Only people who need training
    </label>
  );
}

function Result({
  filtered,
  matrix,
  path,
  slug,
}: {
  filtered: boolean;
  matrix: TrainingMatrixPublic;
  path: string;
  slug: string;
}) {
  if (matrix.data.length === 0) {
    return matrix.count > 0 ? null : (
      <p className="text-muted-foreground">
        {filtered ? (
          <>
            Nobody matches this filter.{" "}
            <Link
              className="inline-flex min-h-11 items-center underline underline-offset-4"
              href={path as Route}
            >
              Show everybody
            </Link>
          </>
        ) : (
          "There are no current employees to show."
        )}
      </p>
    );
  }
  if (matrix.courses.length === 0) {
    return (
      <p className="text-muted-foreground">
        No training is required yet.{" "}
        <Link
          className="underline underline-offset-4"
          href={`/${slug}/training/requirements` as Route}
        >
          See required training
        </Link>
      </p>
    );
  }
  return <TrainingMatrix matrix={matrix} />;
}
