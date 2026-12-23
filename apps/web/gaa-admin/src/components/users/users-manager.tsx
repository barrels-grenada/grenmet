"use client";
"use no memo";

import type {
  ResponseError,
  RolePublic,
  UserPublic,
} from "@barrelsgd/api-client";
import {
  authGetRoleAssignmentsQueryKey,
  useAuthGetRoleAssignments,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@barrelsgd/ui/components/ui/card";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyTitle,
} from "@barrelsgd/ui/components/ui/empty";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@barrelsgd/ui/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@barrelsgd/ui/components/ui/select";
import { useQueryClient } from "@tanstack/react-query";
import type {
  ColumnFiltersState,
  ColumnVisibilityState,
  PaginationState,
  SortingState,
} from "@tanstack/react-table";
import {
  getCoreRowModel,
  getFilteredRowModel,
  getPaginationRowModel,
  getSortedRowModel,
  useLegacyTable,
} from "@tanstack/react-table/legacy";
import { Search } from "lucide-react";
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { TableSkeleton } from "@/components/data-table/table-skeleton";
import type { Pages } from "@/lib/read-pages";
import { AddStaffDialog } from "./add-staff-dialog";
import { CreateAccountDialog } from "./create-account-dialog";
import { CreateUserDialog } from "./create-user-dialog";
import { ManageUserDialog } from "./manage-user-dialog";
import { PagesNotice, RetryNotice } from "./pages-notice";
import {
  isShutOut,
  onceMoreUnlessRefused,
  useAllRoles,
  useAllUsers,
  useForgetRefused,
} from "./use-all-pages";
import { usersColumns } from "./users-columns";
import {
  roleFilterOptions,
  statusFilterOptions,
  toUserRows,
} from "./users-row";
import { UsersTable } from "./users-table";

const ALL_ASSIGNMENTS = authGetRoleAssignmentsQueryKey({});

/** What this page needs to know of a list query. */
interface ListQuery<T> {
  data: T | undefined;
  isError: boolean;
  isFetching: boolean;
  refetch: (options: { cancelRefetch: boolean }) => unknown;
}

// With part of the list missing, "no match" would not be known to be true.
const notAllLoaded = (
  <Empty className="p-6" role="status">
    <EmptyHeader>
      <EmptyTitle>Not everything is loaded</EmptyTitle>
      <EmptyDescription>
        A person who is not shown here may still have an account.
      </EmptyDescription>
    </EmptyHeader>
  </Empty>
);

function countLabel(loaded: number, total: number): string {
  if (loaded < total) return `${loaded} of ${total} people loaded`;
  return `${total} ${total === 1 ? "person" : "people"}`;
}

/** Step back to the last page when the one being shown no longer exists. */
function useLastPageLimit(
  matching: number,
  setPagination: Dispatch<SetStateAction<PaginationState>>
) {
  useEffect(() => {
    setPagination((current) => {
      const last = Math.max(Math.ceil(matching / current.pageSize) - 1, 0);
      return current.pageIndex > last
        ? { ...current, pageIndex: last }
        : current;
    });
  }, [matching, setPagination]);
}

function UsersLoadError({
  queries,
}: {
  queries: {
    error: ResponseError | null;
    isFetched: boolean;
    isFetching: boolean;
    refetch: (options: { cancelRefetch: boolean }) => unknown;
  }[];
}) {
  const shutOut = queries.find((query) => isShutOut(query.error))?.error;
  let message = "Unable to load user management. Please try again.";
  if (shutOut?.status === 401) {
    message = "Your sign-in has ended. Sign in again to manage users.";
  } else if (shutOut) {
    message =
      "You do not have permission to manage users. Contact your administrator if you need access.";
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>Users</h1>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {shutOut ? (
          <p role="alert">{message}</p>
        ) : (
          <RetryNotice
            busy={queries.some((query) => query.isFetching && query.isFetched)}
            message={message}
            onRetry={() => {
              for (const query of queries) {
                query.refetch({ cancelRefetch: false });
              }
            }}
          />
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Says what the lists of this page lack, with a retry. It stands on the page and, because
 * nobody can reach the page behind an open Manage, in Manage too.
 */
function ListNotices({
  assignments,
  people,
  roles,
}: {
  assignments: ListQuery<unknown>;
  people: ListQuery<Pages<unknown>>;
  roles: ListQuery<Pages<unknown>>;
}) {
  const outdated = [people, roles, assignments].filter(
    (query) => query.isError && query.data
  );
  const peopleGap = people.data?.gap ?? null;
  const rolesGap = roles.data?.gap ?? null;
  return (
    <>
      {outdated.length > 0 ? (
        <RetryNotice
          busy={outdated.some((query) => query.isFetching)}
          message="The list could not be loaded again, so it may be out of date."
          onRetry={() => {
            for (const query of outdated) {
              query.refetch({ cancelRefetch: false });
            }
          }}
        />
      ) : null}
      {peopleGap || rolesGap ? (
        <PagesNotice
          busy={people.isFetching || roles.isFetching}
          gaps={[
            ["staff", peopleGap],
            ["roles", rolesGap],
          ]}
          onRetry={() => {
            people.refetch({ cancelRefetch: false });
            roles.refetch({ cancelRefetch: false });
          }}
        />
      ) : null}
    </>
  );
}

/**
 * Manage for one person, started from a row. A row can leave the table meanwhile: by a
 * filter, by another page, or when the list is read again only in part. The dialog belongs
 * to the page, so it stays open, and what it says stays too. It closes when the whole list
 * comes without the person: they are gone, or not in the care of this manager any more. A
 * refused list ends it and forgets the person, so nobody finds them open when it comes back.
 */
function useManage({
  list,
  notices,
  refused,
  roles,
  rolesIncomplete,
}: {
  list: Pages<UserPublic> | undefined;
  notices: ReactNode;
  refused: boolean;
  roles: RolePublic[];
  rolesIncomplete: boolean;
}) {
  const [person, setPerson] = useState<UserPublic | null>(null);
  const [open, setOpen] = useState(false);
  if (refused && person) {
    setPerson(null);
    setOpen(false);
  }
  // Manage was refused first. The table shows the same roles, so it is read anew too.
  const queryClient = useQueryClient();
  const shutOut = useCallback(() => {
    setPerson(null);
    setOpen(false);
    queryClient.resetQueries({ exact: true, queryKey: ALL_ASSIGNMENTS });
  }, [queryClient]);
  // What the list says now, or what it said last.
  const listed = person && list?.items.find((user) => user.id === person.id);
  if (listed && listed !== person) setPerson(listed);
  const lost = open && list?.gap === null && !listed ? person : null;
  useEffect(() => {
    if (!lost) return;
    setOpen(false);
    toast.info(
      `${lost.username} is not in your staff list any more, so Manage was closed.`,
      { id: "manage-closed" }
    );
  }, [lost]);
  return {
    dialog: person && (
      <ManageUserDialog
        key={person.id}
        notices={notices}
        onOpenChange={setOpen}
        onShutOut={shutOut}
        open={open && !lost}
        roles={roles}
        rolesIncomplete={rolesIncomplete}
        user={person}
      />
    ),
    start(user: UserPublic) {
      setPerson(user);
      setOpen(true);
    },
  };
}

export function UsersManager() {
  const actor = useSessionUser();
  const usersQuery = useAllUsers();
  const rolesQuery = useAllRoles();
  const assignmentsQuery = useAuthGetRoleAssignments(
    {},
    { query: { retry: onceMoreUnlessRefused } }
  );
  useForgetRefused(ALL_ASSIGNMENTS, assignmentsQuery.error);

  const roles = useMemo(() => rolesQuery.data?.items ?? [], [rolesQuery.data]);
  const rolesGap = rolesQuery.data?.gap ?? null;
  // An old list can lack a role as well.
  const rolesIncomplete = rolesQuery.isError || Boolean(rolesGap);
  const rows = useMemo(
    () =>
      toUserRows(
        usersQuery.data?.items ?? [],
        roles,
        assignmentsQuery.data?.data ?? []
      ),
    [usersQuery.data, roles, assignmentsQuery.data]
  );

  const notices = (
    <ListNotices
      assignments={assignmentsQuery}
      people={usersQuery}
      roles={rolesQuery}
    />
  );
  const queries = [usersQuery, rolesQuery, assignmentsQuery];
  const accessDenied = queries.some((query) => isShutOut(query.error));
  const manage = useManage({
    list: usersQuery.data,
    notices,
    refused: accessDenied,
    roles,
    rolesIncomplete,
  });

  const [rowSelection, setRowSelection] = useState({});
  const [sorting, setSorting] = useState<SortingState>([
    { id: "joinedDate", desc: true },
  ]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  const [columnVisibility, setColumnVisibility] =
    useState<ColumnVisibilityState>({
      search: false,
    });
  const [pagination, setPagination] = useState<PaginationState>({
    pageIndex: 0,
    pageSize: 10,
  });

  const table = useLegacyTable({
    data: rows,
    columns: usersColumns,
    meta: { onManage: manage.start },
    state: {
      rowSelection,
      sorting,
      columnFilters,
      columnVisibility,
      pagination,
    },
    getRowId: (row) => row.user.id,
    autoResetPageIndex: false,
    enableRowSelection: true,
    onRowSelectionChange: setRowSelection,
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onColumnVisibilityChange: setColumnVisibility,
    onPaginationChange: setPagination,
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    getPaginationRowModel: getPaginationRowModel(),
    getSortedRowModel: getSortedRowModel(),
  });

  // A refreshed list can be shorter than the page being shown.
  useLastPageLimit(table.getFilteredRowModel().rows.length, setPagination);

  const peopleCount = countLabel(rows.length, usersQuery.data?.total ?? 0);

  const roleOptions = roleFilterOptions(roles);
  const searchQuery =
    (table.getColumn("search")?.getFilterValue() as string) ?? "";
  const roleFilter =
    (table.getColumn("role")?.getFilterValue() as string) ?? roleOptions[0];
  const statusFilter =
    (table.getColumn("status")?.getFilterValue() as string) ??
    statusFilterOptions[0];
  const selectedCount = table.getFilteredSelectedRowModel().rows.length;
  const filtered =
    Boolean(searchQuery) ||
    roleFilter !== roleOptions[0] ||
    statusFilter !== statusFilterOptions[0];
  // An empty list is explained: no staff at all, or nothing matches the filters.
  const emptyState = filtered ? (
    <Empty className="p-6" role="status">
      <EmptyHeader>
        <EmptyTitle>No staff match these filters</EmptyTitle>
        <EmptyDescription>
          Change the search, role or status filter to see more people.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  ) : (
    <Empty className="p-6" role="status">
      <EmptyHeader>
        <EmptyTitle>No staff yet</EmptyTitle>
        <EmptyDescription>
          Add the first person with Create user above, then give them a role.
          Their details and roles appear here.
        </EmptyDescription>
      </EmptyHeader>
    </Empty>
  );

  function setColumnSelectFilter(columnId: string, value: string | null) {
    table
      .getColumn(columnId)
      ?.setFilterValue(!value || value === "All" ? undefined : value);
    table.setPageIndex(0);
  }

  // Only a list that was never read closes the page. A list that could not be read
  // again keeps its rows, and with them an open Manage and what it says.
  const loadFailed = queries.some(
    (query) =>
      !query.data && (query.isError || (query.isPending && query.isFetched))
  );
  // Then nobody can say that a person who is not shown does not exist.
  const unsure =
    queries.some((query) => query.isError) ||
    Boolean(usersQuery.data?.gap || rolesGap);
  const loading = queries.some((query) => query.isPending);

  if (accessDenied || loadFailed) {
    return <UsersLoadError queries={queries} />;
  }

  if (loading) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>
            <h1>Users</h1>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <TableSkeleton columns={5} label="Loading users" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      {/* The buttons get a line of their own until there is room beside the text. */}
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 2xl:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">
          <h1>Users</h1>
        </CardTitle>
        <CardDescription className="max-w-prose leading-snug">
          {actor?.is_superuser
            ? "Onboard staff, appoint roles, and manage account access."
            : "Manage department employment and ordinary staff self-service. Special duties and account security require a system administrator."}
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto mt-2 flex w-full flex-wrap items-center justify-start gap-2 justify-self-stretch 2xl:col-start-2 2xl:row-span-2 2xl:row-start-1 2xl:mt-0 2xl:w-auto 2xl:justify-end 2xl:justify-self-end">
          <InputGroup className="h-7 w-full sm:w-64">
            <InputGroupAddon align="inline-start">
              <Search className="size-3.5" />
            </InputGroupAddon>
            <InputGroupInput
              aria-label="Search users"
              className="h-7"
              onChange={(event) => {
                table
                  .getColumn("search")
                  ?.setFilterValue(event.target.value || undefined);
                table.setPageIndex(0);
              }}
              placeholder="Search users..."
              value={searchQuery}
            />
          </InputGroup>
          <AddStaffDialog />
          {actor?.is_superuser && (
            <>
              <CreateAccountDialog size="sm" />
              <CreateUserDialog
                roles={roles}
                rolesIncomplete={rolesIncomplete}
              />
            </>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 px-0">
        <div className="flex flex-col gap-4 px-4 empty:hidden">{notices}</div>

        <div className="flex flex-wrap items-center justify-between gap-3 px-4">
          <div className="flex flex-wrap items-center gap-3">
            <Select
              onValueChange={(value) => setColumnSelectFilter("role", value)}
              value={roleFilter}
            >
              <SelectTrigger size="sm">
                <span className="text-muted-foreground">Role:</span>
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start" alignItemWithTrigger={false}>
                <SelectGroup>
                  {roleOptions.map((option) => (
                    <SelectItem key={option} value={option}>
                      {option}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>

            <Select
              onValueChange={(value) => setColumnSelectFilter("status", value)}
              value={statusFilter}
            >
              <SelectTrigger size="sm">
                <span className="text-muted-foreground">Status:</span>
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start" alignItemWithTrigger={false}>
                <SelectGroup>
                  {statusFilterOptions.map((option) => (
                    <SelectItem key={option} value={option}>
                      {option}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="text-muted-foreground px-4 text-sm tabular-nums">
          {peopleCount} · {selectedCount} selected
        </div>

        <UsersTable
          emptyState={unsure ? notAllLoaded : emptyState}
          table={table}
        />
        {manage.dialog}
      </CardContent>
    </Card>
  );
}
