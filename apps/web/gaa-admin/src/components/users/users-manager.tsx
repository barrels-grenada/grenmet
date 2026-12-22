"use client";
"use no memo";

import { useAuthGetRoleAssignments } from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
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
import { Kbd } from "@barrelsgd/ui/components/ui/kbd";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@barrelsgd/ui/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@barrelsgd/ui/components/ui/tabs";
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
import {
  Cog,
  Download,
  Grid,
  Rows3,
  Search,
  SlidersHorizontal,
} from "lucide-react";
import type { Dispatch, SetStateAction } from "react";
import { useEffect, useMemo, useState } from "react";
import { TableSkeleton } from "@/components/data-table/table-skeleton";
import { AddStaffDialog } from "./add-staff-dialog";
import { CreateAccountDialog } from "./create-account-dialog";
import { CreateUserDialog } from "./create-user-dialog";
import { PagesNotice, RetryNotice } from "./pages-notice";
import { useAllRoles, useAllUsers } from "./use-all-pages";
import { usersColumns } from "./users-columns";
import {
  roleFilterOptions,
  statusFilterOptions,
  toUserRows,
} from "./users-row";
import { UsersTable } from "./users-table";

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
  accessDenied,
  queries,
}: {
  accessDenied: boolean;
  queries: {
    isFetched: boolean;
    isFetching: boolean;
    refetch: (options: { cancelRefetch: boolean }) => unknown;
  }[];
}) {
  const message = accessDenied
    ? "You do not have permission to manage users. Contact your administrator if you need access."
    : "Unable to load user management. Please try again.";
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <h1>Users</h1>
        </CardTitle>
      </CardHeader>
      <CardContent>
        {accessDenied ? (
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

export function UsersManager() {
  const actor = useSessionUser();
  const usersQuery = useAllUsers();
  const rolesQuery = useAllRoles();
  const assignmentsQuery = useAuthGetRoleAssignments({});

  const roles = useMemo(() => rolesQuery.data?.items ?? [], [rolesQuery.data]);
  const rolesGap = rolesQuery.data?.gap ?? null;
  const rolesIncomplete = Boolean(rolesGap);
  const rows = useMemo(
    () =>
      toUserRows(
        usersQuery.data?.items ?? [],
        roles,
        assignmentsQuery.data?.data ?? []
      ),
    [usersQuery.data, roles, assignmentsQuery.data]
  );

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
    meta: { roles, rolesIncomplete },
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

  const peopleGap = usersQuery.data?.gap ?? null;
  const incomplete = Boolean(peopleGap || rolesGap);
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

  const queries = [usersQuery, rolesQuery, assignmentsQuery];
  const accessDenied = queries.some((query) => query.error?.status === 403);
  const loadFailed = queries.some(
    (query) => query.isError || (query.isPending && query.isFetched)
  );
  const loading = queries.some((query) => query.isPending);

  if (accessDenied || loadFailed) {
    return <UsersLoadError accessDenied={accessDenied} queries={queries} />;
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
      <CardHeader className="border-b has-data-[slot=card-action]:grid-cols-1 md:has-data-[slot=card-action]:grid-cols-[1fr_auto]">
        <CardTitle className="text-xl leading-none">
          <h1>Users</h1>
        </CardTitle>
        <CardDescription className="max-w-sm leading-snug">
          {actor?.is_superuser
            ? "Onboard staff, appoint roles, and manage account access."
            : "Manage department employment and ordinary staff self-service. Special duties and account security require a system administrator."}
        </CardDescription>
        <CardAction className="col-start-1 row-start-auto flex w-full flex-wrap justify-start gap-2 justify-self-stretch md:col-start-2 md:row-span-2 md:row-start-1 md:w-auto md:flex-nowrap md:justify-end md:justify-self-end">
          <InputGroup className="h-7 w-full md:w-64">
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
            <InputGroupAddon align="inline-end">
              <Kbd className="h-4 text-[10px]">⌘K</Kbd>
            </InputGroupAddon>
          </InputGroup>
          <Button size="sm" variant="outline">
            <SlidersHorizontal /> Hide
          </Button>
          <Button size="sm" variant="outline">
            <Cog /> Customize
          </Button>
          <Button size="sm" variant="outline">
            <Download /> Export
          </Button>
          <AddStaffDialog />
          {actor?.is_superuser && (
            <>
              <CreateAccountDialog />
              <CreateUserDialog
                roles={roles}
                rolesIncomplete={rolesIncomplete}
              />
            </>
          )}
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-col gap-4 px-0">
        {incomplete && (
          <div className="px-4">
            <PagesNotice
              busy={usersQuery.isFetching || rolesQuery.isFetching}
              gaps={[
                ["staff", peopleGap],
                ["roles", rolesGap],
              ]}
              onRetry={() => {
                usersQuery.refetch({ cancelRefetch: false });
                rolesQuery.refetch({ cancelRefetch: false });
              }}
            />
          </div>
        )}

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

        <div className="flex items-center justify-between gap-3 px-4">
          <div className="text-muted-foreground text-sm tabular-nums">
            {peopleCount} · {selectedCount} selected
          </div>

          <Tabs defaultValue="list">
            <TabsList>
              <TabsTrigger aria-label="List view" value="list">
                <Rows3 />
              </TabsTrigger>
              <TabsTrigger aria-label="Grid view" value="grid">
                <Grid />
              </TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        <UsersTable
          emptyState={incomplete ? notAllLoaded : emptyState}
          table={table}
        />
      </CardContent>
    </Card>
  );
}
