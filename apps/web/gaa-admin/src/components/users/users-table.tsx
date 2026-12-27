"use client";
"use no memo";

import {
  Pagination,
  PaginationContent,
  PaginationEllipsis,
  PaginationItem,
  PaginationLink,
  PaginationNext,
  PaginationPrevious,
} from "@barrelsgd/ui/components/ui/pagination";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@barrelsgd/ui/components/ui/select";
import { Separator } from "@barrelsgd/ui/components/ui/separator";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@barrelsgd/ui/components/ui/table";
import { cn } from "@barrelsgd/ui/lib/utils";
import { flexRender } from "@tanstack/react-table";
import type { LegacyReactTable } from "@tanstack/react-table/legacy";
import type { MouseEvent, ReactNode } from "react";

import { RowCards } from "@/components/data-table/row-cards";
import type { UserRow } from "./users-row";

function preventPaginationNavigation(event: MouseEvent<HTMLAnchorElement>) {
  event.preventDefault();
}

function getPageNumbers(currentPage: number, pageCount: number) {
  if (pageCount <= 3) {
    return Array.from({ length: pageCount }, (_, index) => index + 1);
  }

  if (currentPage <= 2) return [1, 2, 3];
  if (currentPage >= pageCount - 1)
    return [pageCount - 2, pageCount - 1, pageCount];

  return [currentPage - 1, currentPage, currentPage + 1];
}

export function UsersTable({
  emptyState,
  table,
}: {
  /** What an empty list says (no staff yet, or no match). */
  emptyState: ReactNode;
  table: LegacyReactTable<UserRow>;
}) {
  const pageCount = Math.max(table.getPageCount(), 1);
  const currentPage = Math.min(
    table.getState().pagination.pageIndex + 1,
    pageCount
  );
  const pageNumbers = getPageNumbers(currentPage, pageCount);
  const rowsPerPage = `${table.getState().pagination.pageSize}`;

  return (
    <div className="flex flex-1 flex-col gap-4" data-content-width="wide">
      <div className="hidden md:block">
        <Table className="**:data-[slot='table-cell']:px-4 **:data-[slot='table-head']:px-4">
          <TableHeader className="[&_tr]:border-t">
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => (
                  <TableHead className="py-4 font-normal" key={header.id}>
                    {header.isPlaceholder
                      ? null
                      : flexRender(
                          header.column.columnDef.header,
                          header.getContext()
                        )}
                  </TableHead>
                ))}
              </TableRow>
            ))}
          </TableHeader>

          <TableBody>
            {table.getRowModel().rows.length ? (
              table.getRowModel().rows.map((row) => (
                <TableRow
                  className="border-border/60 hover:bg-white/2.5"
                  data-state={row.getIsSelected() && "selected"}
                  key={row.id}
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell className="px-3 py-4 align-middle" key={cell.id}>
                      {flexRender(
                        cell.column.columnDef.cell,
                        cell.getContext()
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell
                  className="p-4"
                  colSpan={table.getVisibleLeafColumns().length}
                >
                  {emptyState}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>

      <RowCards empty={emptyState} table={table} />

      <Separator />

      <div className="flex items-center justify-between px-4">
        <div className="text-muted-foreground flex items-center gap-4 text-sm">
          <div className="flex items-center gap-2">
            <span id="users-rows-per-page-label">Rows per page</span>
            <Select
              onValueChange={(value) => table.setPageSize(Number(value))}
              value={`${table.getState().pagination.pageSize}`}
            >
              <SelectTrigger
                aria-labelledby="users-rows-per-page-label"
                className="w-20"
                id="users-rows-per-page"
                size="sm"
              >
                <SelectValue placeholder={rowsPerPage} />
              </SelectTrigger>
              <SelectContent side="top">
                <SelectGroup>
                  {[10, 20, 30, 40, 50].map((pageSize) => (
                    <SelectItem key={pageSize} value={`${pageSize}`}>
                      {pageSize}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          </div>
          <span>
            Page {currentPage} of {pageCount}
          </span>
        </div>

        <Pagination className="mx-0 w-auto justify-start md:justify-end">
          <PaginationContent>
            <PaginationItem>
              <PaginationPrevious
                className={cn(
                  // Icon-only (text=""): keep a 32px target, not 18px.
                  "min-w-8 justify-center",
                  !table.getCanPreviousPage() &&
                    "pointer-events-none opacity-50"
                )}
                href="#"
                onClick={(event) => {
                  preventPaginationNavigation(event);
                  table.previousPage();
                }}
                size="icon"
                text=""
              />
            </PaginationItem>
            {(pageNumbers[0] ?? 0) > 1 ? (
              <PaginationItem>
                <PaginationEllipsis />
              </PaginationItem>
            ) : null}
            {pageNumbers.map((pageNumber) => (
              <PaginationItem key={`page-${pageNumber}`}>
                <PaginationLink
                  href="#"
                  isActive={
                    table.getState().pagination.pageIndex === pageNumber - 1
                  }
                  onClick={(event) => {
                    preventPaginationNavigation(event);
                    table.setPageIndex(pageNumber - 1);
                  }}
                >
                  {pageNumber}
                </PaginationLink>
              </PaginationItem>
            ))}
            {(pageNumbers.at(-1) ?? 0) < pageCount ? (
              <PaginationItem>
                <PaginationEllipsis />
              </PaginationItem>
            ) : null}
            <PaginationItem>
              <PaginationNext
                className={cn(
                  // Icon-only (text=""): keep a 32px target, not 18px.
                  "min-w-8 justify-center",
                  !table.getCanNextPage() && "pointer-events-none opacity-50"
                )}
                href="#"
                onClick={(event) => {
                  preventPaginationNavigation(event);
                  table.nextPage();
                }}
                size="icon"
                text=""
              />
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      </div>
    </div>
  );
}
