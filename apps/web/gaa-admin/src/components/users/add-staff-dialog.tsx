"use client";

import { useHrGetOrganisations } from "@barrelsgd/api-client";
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

/** Add staff from the Users list: account, department, roles and approval in one step. */
export function AddStaffDialog() {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState("");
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
        Add staff
      </DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Add staff</DialogTitle>
          <DialogDescription>
            One step: finds or creates the account, saves the department and
            grade, grants the roles and approves access. A new person gets an
            invitation by email that works for 7 days. They sign in with an
            emailed code.
          </DialogDescription>
        </DialogHeader>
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
        {open && organisationId && grades.data && (
          <AddStaffForm
            checkIn="Users"
            grades={grades.data}
            key={organisationId}
            onDone={readAgain}
            onNotKnown={readAgain}
            organisationId={organisationId}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}
