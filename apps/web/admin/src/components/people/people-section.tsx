import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@barrelsgd/ui/components/ui/table";
import Link from "next/link";
import { ConsolePager } from "@/components/console-pager";
import type { PeopleQuery } from "@/lib/people-form";
import { PEOPLE_PAGE_SIZE, peopleHref } from "@/lib/people-form";
import { listPeople } from "@/lib/roles-api";
import { unreadable } from "@/lib/roles-errors";

const STATUS_LABELS: Record<string, string> = {
  active: "Active",
  inactive: "Inactive",
  pending: "Pending approval",
};

const SELECT_CLASS =
  "w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** Search and status filter. A plain GET form: the list reloads from the server. */
export function PeopleSearch({ query }: { query: PeopleQuery }) {
  return (
    <form
      action="/people"
      className="grid gap-3 md:grid-cols-[1fr_12rem_auto] md:items-end"
      method="get"
    >
      <div className="space-y-2">
        <Label htmlFor="people-q">Search</Label>
        <Input
          defaultValue={query.search ?? ""}
          id="people-q"
          maxLength={100}
          name="q"
          placeholder="Name, email or username"
          type="search"
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="people-status">Status</Label>
        <select
          className={SELECT_CLASS}
          defaultValue={query.status ?? ""}
          id="people-status"
          name="status"
        >
          <option value="">Any status</option>
          <option value="active">Active</option>
          <option value="pending">Pending approval</option>
          <option value="inactive">Inactive</option>
        </select>
      </div>
      <Button type="submit" variant="outline">
        Apply
      </Button>
    </form>
  );
}

/** Every person across organisations, paged in SQL. Empty and error states shown. */
export async function PeopleSection({
  accessToken,
  query,
}: {
  accessToken: string;
  query: PeopleQuery;
}) {
  let page: Awaited<ReturnType<typeof listPeople>>;
  try {
    page = await listPeople(accessToken, {
      page: query.page,
      search: query.search,
      size: PEOPLE_PAGE_SIZE,
      status: query.status,
    });
  } catch (error) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {unreadable(error, "admin-people")}
      </p>
    );
  }

  const lastPage = Math.max(1, Math.ceil(page.count / PEOPLE_PAGE_SIZE));
  return (
    <div className="space-y-3">
      {page.data.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {query.search || query.status
            ? "No people match these filters."
            : "No people yet."}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Organisations</TableHead>
                <TableHead>Roles</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.data.map((person) => (
                <TableRow key={person.id}>
                  <TableCell className="font-medium">
                    <Link className="underline" href={`/people/${person.id}`}>
                      {person.full_name || person.email}
                    </Link>
                    {person.is_superuser ? (
                      <Badge className="ml-2" variant="outline">
                        Superuser
                      </Badge>
                    ) : null}
                  </TableCell>
                  <TableCell>{person.email}</TableCell>
                  <TableCell className="text-muted-foreground">
                    {(person.organisations ?? []).length === 0
                      ? "None"
                      : (person.organisations ?? [])
                          .map((o) => o.name)
                          .join(", ")}
                  </TableCell>
                  <TableCell className="text-muted-foreground">
                    {(person.role_names ?? []).length === 0
                      ? "None"
                      : (person.role_names ?? []).join(", ")}
                  </TableCell>
                  <TableCell>
                    {STATUS_LABELS[person.status] ?? person.status}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <ConsolePager
        count={page.count}
        label="People pages"
        lastPage={lastPage}
        nextHref={
          query.page < lastPage ? peopleHref(query, query.page + 1) : undefined
        }
        page={query.page}
        previousHref={
          query.page > 1 ? peopleHref(query, query.page - 1) : undefined
        }
      />
    </div>
  );
}
