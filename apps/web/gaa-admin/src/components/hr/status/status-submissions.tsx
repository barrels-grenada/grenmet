"use client";

import {
  hrGetStatusReportsQueryKey,
  useHrDeleteStatusReport,
  useHrGetStatusReports,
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

function yesNo(value: boolean | null | undefined) {
  if (value == null) {
    return "—";
  }
  return value ? "Yes" : "No";
}

/** Department status reports. The list endpoint needs the `status.report.read`
 *  permission, so it 403s for plain staff — render nothing in that case. */
export function StatusSubmissions() {
  const query = useHrGetStatusReports({});
  const queryClient = useQueryClient();
  const sessionUser = useSessionUser();
  const deleteMutation = useHrDeleteStatusReport();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const reports = query.data?.data ?? [];

  async function remove(id: string) {
    setPendingId(id);
    try {
      await deleteMutation.mutateAsync({ path: { report_id: id } });
      await queryClient.invalidateQueries({
        queryKey: hrGetStatusReportsQueryKey({}),
      });
      toast.success("Draft deleted");
    } catch (error) {
      const detail = failureText(error);
      toast.error(`Delete failed: ${detail}`);
    } finally {
      setPendingId(null);
    }
  }

  if (query.isLoading || query.isError || reports.length === 0) {
    return null;
  }

  return (
    <div className="bg-card flex flex-col gap-3 rounded-xl border p-4">
      <h2 className="text-lg font-medium">Submitted status reports</h2>
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead className="text-muted-foreground text-left">
            <tr>
              <th className="py-1.5 pr-3 font-medium">Date</th>
              <th className="py-1.5 pr-3 font-medium">Shift</th>
              <th className="py-1.5 pr-3 font-medium">Ops affected</th>
              <th className="py-1.5 pr-3 font-medium">Date submitted</th>
              <th className="py-1.5 pr-3 font-medium">Status</th>
              <th className="py-1.5 text-right font-medium">Actions</th>
            </tr>
          </thead>
          <tbody>
            {reports.map((report) => {
              const isOwnedDraft =
                isEditableStatus(report.status) &&
                report.submitted_by_user_id === sessionUser.id;
              return (
                <tr className="border-border border-t" key={report.id}>
                  <td className="py-1.5 pr-3">{report.report_date}</td>
                  <td className="py-1.5 pr-3">
                    {report.shift_period ?? report.shift_code}
                  </td>
                  <td className="py-1.5 pr-3">
                    {yesNo(report.affected_operations)}
                  </td>
                  <td className="py-1.5 pr-3">
                    {formatSubmissionDate(report)}
                  </td>
                  <td className="py-1.5 pr-3">
                    <RequestStatusBadge status={report.status} />
                    <ReturnedReason
                      reason={report.returned_reason}
                      status={report.status}
                    />
                  </td>
                  <td className="py-1.5 text-right">
                    {isOwnedDraft ? (
                      <div className="flex justify-end gap-1">
                        <Button
                          render={
                            <Link href={`/hr/status?draft=${report.id}`} />
                          }
                          size="sm"
                          variant="ghost"
                        >
                          <Pencil data-icon="inline-start" />
                          Edit
                        </Button>
                        {report.status === "DRAFT" && (
                          <Button
                            disabled={pendingId === report.id}
                            onClick={() => remove(report.id)}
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
