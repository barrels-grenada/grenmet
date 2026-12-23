import type {
  OrganisationAdminListPublic,
  OrganisationAdminPublic,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@barrelsgd/ui/components/ui/empty";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@barrelsgd/ui/components/ui/table";
import type { Route } from "next";
import Link from "next/link";
import { ConsolePager } from "@/components/console-pager";
import type { OrganisationFilters } from "@/lib/api";
import { listOrganisations, ORGANISATIONS_PAGE_SIZE } from "@/lib/api";

const ENROLMENT_REQUIRED = /mfa_enrolment_required/u;
const SIGN_IN_AGAIN = /^Sign in again/u;

/** Fixed words for a 403; the API's own sentence is never shown. */
function refusalWords(detail: string): string {
  if (ENROLMENT_REQUIRED.test(detail)) {
    return "Set up two-step verification in account security to see organisations.";
  }
  if (SIGN_IN_AGAIN.test(detail)) {
    return "Sign in again with your authenticator or recovery code to see organisations.";
  }
  return "Your account cannot list organisations.";
}

export async function OrganisationResults({
  accessToken,
  filters,
  isSuperuser,
}: {
  accessToken: string;
  filters: OrganisationFilters;
  isSuperuser: boolean;
}) {
  let list: OrganisationAdminListPublic;
  try {
    list = await listOrganisations(accessToken, filters);
  } catch (error) {
    if (!isAuthApiError(error) || error.status !== 403) throw error;
    return (
      <p className="text-muted-foreground text-sm" role="alert">
        {refusalWords(error.detail)}
      </p>
    );
  }

  const { page, q, status, kind } = filters;
  const lastPage = Math.max(1, Math.ceil(list.count / ORGANISATIONS_PAGE_SIZE));
  const linkTo = (target: number) => {
    const next = new URLSearchParams();
    if (q) next.set("q", q);
    if (status) next.set("status", status);
    if (kind) next.set("kind", kind);
    next.set("page", String(target));
    return `/organisations?${next}`;
  };

  if (list.count > 0 && page > lastPage) {
    return (
      <p role="status">
        This page is empty.{" "}
        <Link className="underline" href={linkTo(1) as Route}>
          Return to the first page
        </Link>
      </p>
    );
  }

  return (
    <>
      <OrganisationTable
        filtered={Boolean(q || status || kind)}
        isSuperuser={isSuperuser}
        rows={list.data}
      />
      {list.count > 0 ? (
        <ConsolePager
          count={list.count}
          label="Organisation pages"
          lastPage={lastPage}
          nextHref={page < lastPage ? linkTo(page + 1) : undefined}
          page={page}
          previousHref={page > 1 ? linkTo(page - 1) : undefined}
        />
      ) : null}
    </>
  );
}

function EmptyOrganisations({
  filtered,
  isSuperuser,
}: {
  filtered: boolean;
  isSuperuser: boolean;
}) {
  const hasActions = filtered || isSuperuser;
  return (
    <Empty role="status">
      <EmptyHeader>
        <EmptyTitle>
          {filtered ? "No organisations match" : "No organisations yet"}
        </EmptyTitle>
        {hasActions ? (
          <EmptyDescription>
            {filtered
              ? "Clear the search and filters to see every organisation."
              : "Create the first organisation to add members and apps."}
          </EmptyDescription>
        ) : null}
      </EmptyHeader>
      {hasActions ? (
        <EmptyContent className="flex-row flex-wrap justify-center">
          {filtered ? (
            <Button
              nativeButton={false}
              render={<Link href="/organisations" />}
              variant="outline"
            >
              Clear filters
            </Button>
          ) : null}
          {isSuperuser ? (
            <Button
              nativeButton={false}
              render={<Link href="/organisations/new" />}
            >
              New organisation
            </Button>
          ) : null}
        </EmptyContent>
      ) : null}
    </Empty>
  );
}

export function OrganisationTable({
  filtered = false,
  isSuperuser,
  rows,
}: {
  filtered?: boolean;
  isSuperuser: boolean;
  rows: OrganisationAdminPublic[];
}) {
  if (rows.length === 0) {
    return <EmptyOrganisations filtered={filtered} isSuperuser={isSuperuser} />;
  }
  return (
    <Table aria-label="Organisations">
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Kind</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="text-right">Members</TableHead>
          <TableHead>Verification</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.id}>
            <TableCell className="max-w-xs min-w-36 wrap-anywhere whitespace-normal">
              {isSuperuser ? (
                <Link
                  className="font-medium underline-offset-4 hover:underline"
                  href={`/organisations/${encodeURIComponent(row.id)}`}
                >
                  {row.name}
                </Link>
              ) : (
                <span className="font-medium">{row.name}</span>
              )}
              <div className="text-muted-foreground font-mono text-xs">
                {row.slug}
              </div>
            </TableCell>
            <TableCell className="capitalize">{row.kind}</TableCell>
            <TableCell>
              <Badge
                variant={
                  row.status === "active" ? "light-success" : "light-warning"
                }
              >
                {row.status === "active" ? "Active" : "Suspended"}
              </Badge>
            </TableCell>
            <TableCell className="text-right tabular-nums">
              {row.active_member_count}
            </TableCell>
            <TableCell>
              {row.verified_at ? "Verified" : "Not verified"}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
