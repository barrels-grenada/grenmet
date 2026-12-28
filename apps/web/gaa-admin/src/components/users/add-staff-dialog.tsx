"use client";

import {
  useAuthGetUserById,
  useHrGetOrganisations,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@barrelsgd/ui/components/ui/dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { UserPlus } from "lucide-react";
import { useState } from "react";
import { AddStaffForm } from "@/components/hr/setup/add-staff-form";
import { readGrades } from "@/components/hr/setup/setup-api";
import { invalidateKeys } from "@/lib/hr-invalidation";
import { ONLY_ON_SCREEN, onceMoreUnlessRefused } from "./use-all-pages";

/** Add staff from the Users list: account, department, roles and approval in one step. */
export function AddStaffDialog({
  approvalUserId,
}: {
  approvalUserId?: string;
}) {
  const queryClient = useQueryClient();
  const forApproval = approvalUserId !== undefined;
  const [open, setOpen] = useState(forApproval);
  const [selected, setSelected] = useState("");
  const person = useAuthGetUserById(
    { path: { user_id: approvalUserId ?? "" } },
    {
      query: {
        ...ONLY_ON_SCREEN,
        enabled: open && Boolean(approvalUserId),
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        retry: onceMoreUnlessRefused,
      },
    }
  );
  const email = person.isSuccess ? person.data.email : undefined;
  const title = forApproval ? "Approve staff" : "Add staff";
  // Everything on the page, and anew what is being read for the first time right now.
  const readAgain = () => invalidateKeys(queryClient, [[]]);
  const organisations = useHrGetOrganisations({ query: { enabled: open } });
  const choices = organisations.data ?? [];
  const organisationId =
    selected || (choices.length === 1 ? (choices[0]?.id ?? "") : "");
  const grades = useQuery({
    queryKey: ["add-staff-grades", organisationId],
    queryFn: () => readGrades(organisationId),
    enabled: open && Boolean(organisationId),
  });

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      <DialogTrigger render={<Button size="sm" type="button" />}>
        <UserPlus data-icon="inline-start" />
        {title}
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {forApproval
              ? "Choose a department, grade and roles for this account."
              : "One step: finds or creates the account, saves the department and grade, grants the roles and approves access. The person gets one email and signs in with an emailed code."}
          </DialogDescription>
        </DialogHeader>
        {forApproval && (!approvalUserId || person.isError) && (
          <p role="alert">
            Unable to load this account. Open it again from Users.
          </p>
        )}
        {approvalUserId && person.isPending && <p>Loading account…</p>}
        {choices.length > 1 && (
          <label>
            Organisation
            <select
              className="border-border bg-background block w-full rounded border p-2"
              onChange={(event) => setSelected(event.target.value)}
              value={organisationId}
            >
              <option value="">Choose an organisation</option>
              {choices.map((organisation) => (
                <option key={organisation.id} value={organisation.id}>
                  {organisation.name}
                </option>
              ))}
            </select>
          </label>
        )}
        {organisations.isError && (
          <p role="alert">Unable to load organisations. Close and retry.</p>
        )}
        {grades.isError && (
          <p role="alert">Unable to load grades for this organisation.</p>
        )}
        {/* Not kept for the fade-out: a change that waits for its code ends at once. */}
        {open && organisationId && grades.data && (!forApproval || email) && (
          <AddStaffForm
            checkIn="Users"
            email={email}
            expectedUserId={approvalUserId}
            grades={grades.data}
            key={`${organisationId} ${email ?? ""}`}
            onDone={readAgain}
            onNotKnown={readAgain}
            organisationId={organisationId}
            submitLabel={title}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
