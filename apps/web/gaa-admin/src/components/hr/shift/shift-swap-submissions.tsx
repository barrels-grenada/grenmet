"use client";

import {
  hrListMyShiftSwapsQueryKey,
  useHrDeleteShiftSwap,
  useHrGetHrProfileMe,
  useHrListDepartmentMembers,
  useHrListMyShiftSwaps,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useQueryClient } from "@tanstack/react-query";
import { Pencil, Trash2 } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { toast } from "sonner";
import {
  isEditableStatus,
  RequestStatusBadge,
  ReturnedReason,
} from "@/components/hr/request-status";
import { formatSubmissionDate } from "@/components/hr/submission-date";
import { failureText } from "@/lib/page-account";
import { nameByUserId } from "@/lib/people";

export function ShiftSwapSubmissions() {
  const query = useHrListMyShiftSwaps({});
  const queryClient = useQueryClient();
  const sessionUser = useSessionUser();
  const deleteMutation = useHrDeleteShiftSwap();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const profileQuery = useHrGetHrProfileMe();
  const departmentId = profileQuery.data?.employment?.department?.id;
  const membersQuery = useHrListDepartmentMembers(
    { path: { department_id: departmentId ?? "" } },
    { query: { enabled: Boolean(departmentId) } }
  );
  const swaps = query.data?.data ?? [];
  const memberNames = nameByUserId(membersQuery.data?.data ?? []);

  async function remove(id: string) {
    setPendingId(id);
    try {
      await deleteMutation.mutateAsync({ path: { shift_swap_id: id } });
      await queryClient.invalidateQueries({
        queryKey: hrListMyShiftSwapsQueryKey({}),
      });
      toast.success("Draft deleted");
    } catch (error) {
      const detail = failureText(error);
      toast.error(`Delete failed: ${detail}`);
    } finally {
      setPendingId(null);
    }
  }

  if (query.isLoading || swaps.length === 0) {
    return null;
  }

  return (
    <div className="bg-card flex flex-col gap-3 rounded-xl border p-4">
      <h2 className="text-lg font-medium">My shift exchange requests</h2>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead className="text-muted-foreground text-left">
            <tr>
              <th className="py-1.5 pr-3 font-medium">Requested Shift</th>
              <th className="py-1.5 pr-3 font-medium">Return Shift</th>
              <th className="py-1.5 pr-3 font-medium">Counterpart</th>
              <th className="py-1.5 pr-3 font-medium">Date submitted</th>
              <th className="py-1.5 pr-3 font-medium">Status</th>
              <th className="py-1.5 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {swaps.map((swap) => {
              const isOwnedDraft =
                isEditableStatus(swap.status) &&
                swap.requesting_user_id === sessionUser.id;
              return (
                <tr className="border-border border-t" key={swap.id}>
                  <td className="py-1.5 pr-3">
                    {swap.source_date} — {swap.source_shift_code}
                  </td>
                  <td className="py-1.5 pr-3">
                    {swap.target_date} — {swap.target_shift_code}
                  </td>
                  <td className="py-1.5 pr-3">
                    {memberNames.get(swap.counterpart_user_id) ??
                      "Unknown staff member"}
                  </td>
                  <td className="py-1.5 pr-3">{formatSubmissionDate(swap)}</td>
                  <td className="py-1.5 pr-3">
                    <RequestStatusBadge status={swap.status} />
                    <ReturnedReason
                      reason={swap.returned_reason}
                      status={swap.status}
                    />
                  </td>
                  <td className="py-1.5 text-right">
                    {isOwnedDraft ? (
                      <div className="flex justify-end gap-1">
                        <Button
                          render={<Link href={`/hr/shift?draft=${swap.id}`} />}
                          size="sm"
                          variant="ghost"
                        >
                          <Pencil data-icon="inline-start" />
                          Edit
                        </Button>
                        {swap.status === "DRAFT" && (
                          <Button
                            disabled={pendingId === swap.id}
                            onClick={() => remove(swap.id)}
                            size="sm"
                            type="button"
                            variant="ghost"
                          >
                            <Trash2 data-icon="inline-start" />
                            Delete
                          </Button>
                        )}
                      </div>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
