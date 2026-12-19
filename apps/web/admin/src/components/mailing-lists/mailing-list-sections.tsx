import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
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
import type { SubscriberQuery } from "@/lib/mailing-list-form";
import { SUBSCRIBER_PAGE_SIZE, subscribersHref } from "@/lib/mailing-list-form";
import { listMailingLists, listSubscribers } from "@/lib/mailing-lists-api";
import { unreadable } from "@/lib/roles-errors";

const WHEN = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "America/Grenada",
});

const STATUS_LABELS: Record<string, string> = {
  confirmed: "Confirmed",
  pending: "Waiting for confirmation",
  unsubscribed: "Unsubscribed",
};

const SELECT_CLASS =
  "w-full rounded-md border bg-background px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring";

function when(value: string | null | undefined): string {
  return value ? WHEN.format(new Date(value)) : "Not yet";
}

/** Every list with its counts. Empty lists are shown with zeros, never hidden. */
export async function MailingListsSection({
  accessToken,
}: {
  accessToken: string;
}) {
  let lists: Awaited<ReturnType<typeof listMailingLists>>["lists"];
  try {
    lists = (await listMailingLists(accessToken)).lists;
  } catch (error) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {unreadable(error, "admin-mailing-lists")}
      </p>
    );
  }
  if (lists.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">No mailing lists yet.</p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>List</TableHead>
            <TableHead className="text-right">Confirmed</TableHead>
            <TableHead className="text-right">Waiting</TableHead>
            <TableHead className="text-right">Unsubscribed</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {lists.map((list) => (
            <TableRow key={list.list_key}>
              <TableCell className="font-medium">
                <Link
                  className="underline"
                  href={`/mailing-lists/${encodeURIComponent(list.list_key)}`}
                >
                  {list.name}
                </Link>
                <span className="text-muted-foreground ml-2 text-xs">
                  {list.list_key}
                </span>
              </TableCell>
              <TableCell className="text-right">{list.confirmed}</TableCell>
              <TableCell className="text-right">{list.pending}</TableCell>
              <TableCell className="text-right">{list.unsubscribed}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Status filter. A plain GET form: the list reloads from the server. */
export function SubscriberFilter({
  listKey,
  query,
}: {
  listKey: string;
  query: SubscriberQuery;
}) {
  return (
    <form
      action={`/mailing-lists/${encodeURIComponent(listKey)}`}
      className="grid gap-3 md:grid-cols-[16rem_auto] md:items-end"
      method="get"
    >
      <div className="space-y-2">
        <Label htmlFor="subscriber-status">Status</Label>
        <select
          className={SELECT_CLASS}
          defaultValue={query.status ?? ""}
          id="subscriber-status"
          name="status"
        >
          <option value="">Confirmed and waiting</option>
          <option value="confirmed">Confirmed</option>
          <option value="pending">Waiting for confirmation</option>
          <option value="unsubscribed">Unsubscribed</option>
        </select>
      </div>
      <Button type="submit" variant="outline">
        Apply
      </Button>
    </form>
  );
}

/** The people on one list, paged in SQL. Every read is audited by the API. */
export async function SubscribersSection({
  accessToken,
  listKey,
  query,
}: {
  accessToken: string;
  listKey: string;
  query: SubscriberQuery;
}) {
  let page: Awaited<ReturnType<typeof listSubscribers>>;
  try {
    page = await listSubscribers(accessToken, listKey, {
      page: query.page,
      size: SUBSCRIBER_PAGE_SIZE,
      status: query.status,
    });
  } catch (error) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {unreadable(error, "admin-mailing-lists")}
      </p>
    );
  }

  const lastPage = Math.max(1, Math.ceil(page.count / SUBSCRIBER_PAGE_SIZE));
  return (
    <div className="space-y-3">
      {page.data.length === 0 ? (
        <p className="text-muted-foreground text-sm">
          {query.status
            ? "Nobody on this list has this status."
            : "Nobody has signed up to this list yet."}
        </p>
      ) : (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Email</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Signed up</TableHead>
                <TableHead>Confirmed</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {page.data.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="font-medium">
                    {row.email ?? (
                      <span className="text-muted-foreground">
                        Address removed
                      </span>
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant="outline">
                      {STATUS_LABELS[row.status] ?? row.status}
                    </Badge>
                  </TableCell>
                  <TableCell>{when(row.requested_at)}</TableCell>
                  <TableCell>{when(row.confirmed_at)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
      <ConsolePager
        count={page.count}
        label="Sign-up pages"
        lastPage={lastPage}
        nextHref={
          query.page < lastPage
            ? subscribersHref(listKey, query, query.page + 1)
            : undefined
        }
        page={query.page}
        previousHref={
          query.page > 1
            ? subscribersHref(listKey, query, query.page - 1)
            : undefined
        }
      />
    </div>
  );
}
