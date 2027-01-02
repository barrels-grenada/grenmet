"use client";

import type {
  JanitorialBuilding,
  JanitorialContractor,
  JanitorialGrant,
  JanitorialStaffMember,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Field, FieldLabel } from "@barrelsgd/ui/components/ui/field";
import { Input } from "@barrelsgd/ui/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@barrelsgd/ui/components/ui/table";
import type { TwoStepProblem } from "@barrelsgd/ui/lib/two-step-refusal";
import { useMutation } from "@tanstack/react-query";
import { Pencil, Plus, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { Panel, PanelEmpty } from "@/app/(admin)/_components/panel";
import {
  STEP_UP_AGAIN_MESSAGE,
  TWO_STEP_NEEDED,
} from "@/components/users/superuser-action-error";
import { TwoStepNotice } from "@/components/users/two-step-notice";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import {
  grantBuildings,
  linkContractorOrganisation,
  revokeGrant,
  saveContractor,
  saveStaff,
} from "./api";
import {
  ASK_FOR_BUILDING,
  InactiveBadge,
  NO_BUILDING,
  NOTHING_TO_SHOW,
} from "./portal";
import { DetailCell, RecordTable } from "./record-table";
import { ActiveCheckbox, DialogCheckbox, SaveDialog } from "./save-dialog";
import { SaveProblem, saveFailure } from "./save-failure";

type Role = JanitorialStaffMember["role"];

const ROLE_LABELS: Record<Role, string> = {
  cleaner: "Cleaner",
  contractor_supervisor: "Contractor supervisor",
};

export interface GrantHolder {
  email: string | null;
  grants: JanitorialGrant[];
  name: string | null;
  userId: string;
}

/** Active grants grouped per person, people sorted by name. */
export function groupGrants(grants: JanitorialGrant[]): GrantHolder[] {
  const holders = new Map<string, GrantHolder>();
  for (const grant of grants) {
    const holder = holders.get(grant.userId) ?? {
      email: grant.email ?? null,
      grants: [],
      name: grant.name ?? null,
      userId: grant.userId,
    };
    holder.grants.push(grant);
    holders.set(grant.userId, holder);
  }
  return [...holders.values()].sort((a, b) =>
    (a.name ?? a.email ?? "").localeCompare(b.name ?? b.email ?? "")
  );
}

function StaffStatus({ member }: { member: JanitorialStaffMember }) {
  if (!member.active) return <InactiveBadge active={false} />;
  if (!member.accountActive) {
    return <Badge variant="light-warning">Login disabled</Badge>;
  }
  return <Badge variant="light-success">Active</Badge>;
}

type Editing =
  | { type: "contractor"; contractor: JanitorialContractor | null }
  | { type: "staff"; member: JanitorialStaffMember | null }
  | { type: "grant" };

export function StaffManager({
  buildings,
  canManageScope,
  canManageStaff,
  contractors,
  grants,
  hasBuilding,
  shiftsOnly,
  staff,
}: {
  buildings: JanitorialBuilding[];
  canManageScope: boolean;
  canManageStaff: boolean;
  contractors: JanitorialContractor[];
  grants: JanitorialGrant[] | null;
  /** False when the reader sees nobody because no building is assigned to them. */
  hasBuilding: boolean;
  shiftsOnly: boolean;
  staff: JanitorialStaffMember[];
}) {
  const [editing, setEditing] = useState<Editing | null>(null);
  const close = () => setEditing(null);
  const emptyList = hasBuilding
    ? NOTHING_TO_SHOW
    : `${NO_BUILDING}. ${ASK_FOR_BUILDING}`;
  const contractorName = (id: string) =>
    contractors.find((contractor) => contractor.id === id)?.name ?? "—";

  return (
    <div className="space-y-4">
      <Panel
        description="The company that supplies cleaning staff."
        title="Contractor"
      >
        {contractors.length === 0 ? (
          <PanelEmpty>
            {canManageStaff || canManageScope
              ? "No contractor registered yet."
              : emptyList}
          </PanelEmpty>
        ) : (
          <ul className="divide-border divide-y">
            {contractors.map((contractor) => (
              <li
                className="flex items-center justify-between gap-2 py-2 text-sm"
                key={contractor.id}
              >
                <span className="flex flex-wrap items-center gap-2 font-medium wrap-anywhere">
                  {contractor.name}
                  <InactiveBadge active={contractor.active} />
                  {canManageScope ? (
                    <span className="text-muted-foreground text-xs font-normal">
                      {contractor.organisationSlug
                        ? `Organisation: ${contractor.organisationSlug}`
                        : "No organisation linked (photos need one)"}
                    </span>
                  ) : null}
                </span>
                {canManageStaff ? (
                  <Button
                    aria-label={`Edit ${contractor.name}`}
                    className="max-xl:size-11 any-pointer-coarse:size-11"
                    onClick={() =>
                      setEditing({ type: "contractor", contractor })
                    }
                    size="icon-sm"
                    variant="ghost"
                  >
                    <Pencil />
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canManageStaff ? (
          <Button
            className="mt-3 any-pointer-coarse:h-11"
            onClick={() => setEditing({ type: "contractor", contractor: null })}
            size="sm"
            variant="outline"
          >
            <Plus data-icon="inline-start" />
            Add contractor
          </Button>
        ) : null}
      </Panel>

      <Panel
        className="@container"
        description="Cleaners and contractor supervisors. Each needs a Barrels Login account and the janitorial-cleaner (or janitorial-contractor-supervisor) role, assigned under Roles."
        title="Cleaning staff"
      >
        {canManageStaff ? (
          <div className="mb-3 flex justify-end">
            <Button
              className="any-pointer-coarse:h-11"
              disabled={contractors.every((contractor) => !contractor.active)}
              onClick={() => setEditing({ type: "staff", member: null })}
              size="sm"
              variant="outline"
            >
              <Plus data-icon="inline-start" />
              Add staff member
            </Button>
          </div>
        ) : null}
        {shiftsOnly ? (
          <p className="text-muted-foreground mb-3 text-sm">
            This list shows people with shifts in your buildings, including past
            and cancelled shifts.
          </p>
        ) : null}
        {staff.length === 0 ? (
          <PanelEmpty>
            {canManageStaff || canManageScope
              ? "No staff added yet."
              : emptyList}
          </PanelEmpty>
        ) : (
          <RecordTable>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead className="w-28">Badge</TableHead>
                <TableHead>Contractor</TableHead>
                <TableHead className="w-32">Status</TableHead>
                {canManageStaff ? (
                  <TableHead className="w-16">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                ) : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {staff.map((member) => (
                <TableRow
                  className="@max-4xl:relative @max-4xl:py-2"
                  key={member.id}
                >
                  <TableCell className="@max-4xl:py-1 @max-4xl:pr-14">
                    <span className="block font-medium">
                      {member.name ?? "Unknown account"}
                    </span>
                    <span className="text-muted-foreground block text-xs">
                      {member.email}
                    </span>
                  </TableCell>
                  <DetailCell label="Role">
                    {ROLE_LABELS[member.role]}
                  </DetailCell>
                  <DetailCell className="font-mono text-xs" label="Badge">
                    {member.badgeNo ?? "—"}
                  </DetailCell>
                  <DetailCell label="Contractor">
                    {contractorName(member.contractorId)}
                  </DetailCell>
                  <DetailCell label="Status">
                    <StaffStatus member={member} />
                  </DetailCell>
                  {canManageStaff ? (
                    <TableCell className="@max-4xl:absolute @max-4xl:top-1 @max-4xl:right-0 @max-4xl:p-1">
                      <Button
                        aria-label={`Edit ${member.name ?? member.email ?? "staff member"}`}
                        className="max-xl:size-11 any-pointer-coarse:size-11"
                        onClick={() => setEditing({ type: "staff", member })}
                        size="icon-sm"
                        variant="ghost"
                      >
                        <Pencil />
                      </Button>
                    </TableCell>
                  ) : null}
                </TableRow>
              ))}
            </TableBody>
          </RecordTable>
        )}
      </Panel>

      {canManageScope && grants ? (
        <GrantsPanel
          buildings={buildings}
          grants={grants}
          onGrant={() => setEditing({ type: "grant" })}
        />
      ) : null}

      {editing?.type === "contractor" ? (
        <ContractorDialog
          canManageScope={canManageScope}
          contractor={editing.contractor}
          onClose={close}
        />
      ) : null}
      {editing?.type === "staff" ? (
        <StaffDialog
          contractors={contractors}
          member={editing.member}
          onClose={close}
        />
      ) : null}
      {editing?.type === "grant" ? (
        <GrantDialog buildings={buildings} onClose={close} />
      ) : null}
    </div>
  );
}

function GrantsPanel({
  buildings,
  grants,
  onGrant,
}: {
  buildings: JanitorialBuilding[];
  grants: JanitorialGrant[];
  onGrant: () => void;
}) {
  const router = useRouter();
  const revoke = useMutation({ mutationFn: revokeGrant });
  const people = useRef<HTMLDivElement>(null);
  const stepUp = useStepUpRetry(people, { offerPasskey: false });
  const [removing, setRemoving] = useState("");
  const [twoStep, setTwoStep] = useState<TwoStepProblem | null>(null);
  const buildingName = (id: number) =>
    buildings.find((building) => building.id === id)?.name ?? `Building ${id}`;

  /** `what` names the building and the person, for the code prompt. */
  async function onRevoke(
    grant: JanitorialGrant,
    what: string,
    afterCode = false
  ) {
    setTwoStep(null);
    try {
      await revoke.mutateAsync(grant.id);
      toast.success(`${buildingName(grant.buildingId)} access removed`);
      router.refresh();
    } catch (caught) {
      const failure = saveFailure(caught, {
        fallback: "Could not remove access",
        what: `the removal of ${what} was saved`,
      });
      if (failure.kind === "two-step") {
        // The page was left while it was sent: a toast is all that is still read.
        if (stepUp.isGone()) toast.error(TWO_STEP_NEEDED[failure.problem]);
        else setTwoStep(failure.problem);
      } else if (failure.kind === "message") {
        toast.error(failure.message);
        if (failure.maybeSaved) router.refresh();
      } else if (afterCode) toast.error(STEP_UP_AGAIN_MESSAGE);
      else {
        setRemoving(what);
        stepUp.ask(() => void onRevoke(grant, what, true));
      }
    }
  }

  return (
    <Panel
      description="GAA supervisors and managers see and manage only the buildings granted here. Janitorial managers see every building."
      title="Building access"
    >
      <div className="mb-3 flex justify-end">
        <Button
          className="any-pointer-coarse:h-11"
          disabled={revoke.isPending}
          onClick={() => {
            // One change at a time: a removal still waiting for its code ends here.
            stepUp.dismiss();
            setTwoStep(null);
            onGrant();
          }}
          size="sm"
          variant="outline"
        >
          <Plus data-icon="inline-start" />
          Grant buildings
        </Button>
      </div>
      {stepUp.waiting ? (
        <p className="text-sm font-medium">Removing {removing}.</p>
      ) : null}
      {stepUp.prompt}
      {twoStep ? <TwoStepNotice problem={twoStep} /> : null}
      <section aria-label="Building grants" ref={people} tabIndex={-1}>
        {grants.length === 0 ? (
          <PanelEmpty>No building grants yet.</PanelEmpty>
        ) : (
          <ul className="divide-border divide-y">
            {groupGrants(grants).map((holder) => (
              <li className="space-y-2 py-3" key={holder.userId}>
                <p className="text-sm">
                  <span className="font-medium">
                    {holder.name ?? "Unknown account"}
                  </span>{" "}
                  <span className="text-muted-foreground text-xs">
                    {holder.email}
                  </span>
                </p>
                <ul className="flex flex-wrap gap-2">
                  {holder.grants.map((grant) => {
                    const what = `${buildingName(grant.buildingId)} from ${holder.name ?? holder.email}`;
                    return (
                      <li key={grant.id}>
                        <Badge
                          className="h-auto max-w-full gap-1 pr-0.5 whitespace-normal"
                          variant="light-light"
                        >
                          <span className="min-w-0 wrap-anywhere">
                            {buildingName(grant.buildingId)}
                          </span>
                          <button
                            aria-label={`Remove ${what}`}
                            className="hover:bg-background focus-visible:ring-ring grid size-4 shrink-0 place-items-center rounded-full outline-none focus-visible:ring-2 any-pointer-coarse:size-11"
                            disabled={revoke.isPending || stepUp.waiting}
                            onClick={() => onRevoke(grant, what)}
                            type="button"
                          >
                            <X aria-hidden="true" className="size-3" />
                          </button>
                        </Badge>
                      </li>
                    );
                  })}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </section>
    </Panel>
  );
}

/**
 * The organisation is a request of its own, so it is saved alone: after the first of two
 * requests the second can fail, and half of what was asked would be stored.
 */
function saveChanges(
  contractor: JanitorialContractor,
  changed: { active: boolean; name: string; organisationSlug: string }
) {
  const { active, name, organisationSlug } = changed;
  const before = contractor.organisationSlug ?? "";
  if (organisationSlug === before) {
    return saveContractor(contractor.id, {
      name,
      active,
      expectedRevision: contractor.revision,
    });
  }
  if (!organisationSlug) {
    throw new SaveProblem(
      `Nothing was saved. The organisation can be changed here, not removed. It was: ${before}`
    );
  }
  if (name !== contractor.name || active !== contractor.active) {
    throw new SaveProblem(
      "Nothing was saved. Save the organisation on its own, and the company name and Active before or after it."
    );
  }
  return linkContractorOrganisation(contractor.id, {
    organisationSlug,
    expectedRevision: contractor.revision,
  });
}

function ContractorDialog({
  canManageScope,
  contractor,
  onClose,
}: {
  canManageScope: boolean;
  contractor: JanitorialContractor | null;
  onClose: () => void;
}) {
  const id = useId();
  const [name, setName] = useState(contractor?.name ?? "");
  const [active, setActive] = useState(contractor?.active ?? true);
  const [organisation, setOrganisation] = useState(
    contractor?.organisationSlug ?? ""
  );
  const save = async () => {
    const newName = name.trim();
    const organisationSlug = organisation.trim();
    if (!newName) throw new SaveProblem("Enter the company name.");
    if (contractor) {
      return await saveChanges(contractor, {
        active,
        name: newName,
        organisationSlug,
      });
    }
    return await saveContractor(null, {
      name: newName,
      ...(canManageScope && organisationSlug ? { organisationSlug } : {}),
    });
  };

  return (
    <SaveDialog
      onClose={onClose}
      save={save}
      submitLabel="Save contractor"
      success="Contractor saved"
      title={contractor ? "Edit contractor" : "Add contractor"}
    >
      <Field>
        <FieldLabel htmlFor={`${id}-name`}>Company name</FieldLabel>
        <Input
          id={`${id}-name`}
          maxLength={200}
          onChange={(e) => setName(e.target.value)}
          required
          value={name}
        />
      </Field>
      {canManageScope ? (
        <Field>
          <FieldLabel htmlFor={`${id}-organisation`}>
            Organisation (slug)
          </FieldLabel>
          <Input
            disabled={Boolean(contractor?.organisationLocked)}
            id={`${id}-organisation`}
            maxLength={100}
            onChange={(e) => setOrganisation(e.target.value)}
            placeholder="The organisation that owns this company's uploads"
            value={organisation}
          />
          {contractor?.organisationLocked ? (
            <p className="text-muted-foreground text-sm">
              Photos already exist for this company, so its organisation can no
              longer be changed.
            </p>
          ) : null}
        </Field>
      ) : null}
      {contractor ? (
        <ActiveCheckbox
          checked={active}
          id={`${id}-active`}
          onChange={setActive}
        />
      ) : null}
    </SaveDialog>
  );
}

function StaffDialog({
  contractors,
  member,
  onClose,
}: {
  contractors: JanitorialContractor[];
  member: JanitorialStaffMember | null;
  onClose: () => void;
}) {
  const id = useId();
  const choices = contractors.filter(
    (contractor) => contractor.active || contractor.id === member?.contractorId
  );
  const [form, setForm] = useState({
    email: "",
    contractorId: member?.contractorId ?? choices[0]?.id ?? "",
    role: member?.role ?? ("cleaner" as Role),
    badgeNo: member?.badgeNo ?? "",
    active: member?.active ?? true,
  });
  const badgeNo = form.badgeNo.trim() || null;
  const save = () =>
    member
      ? saveStaff(member.id, {
          contractorId: form.contractorId,
          role: form.role,
          badgeNo,
          active: form.active,
          expectedRevision: member.revision,
        })
      : saveStaff(null, {
          email: form.email.trim(),
          contractorId: form.contractorId,
          role: form.role,
          badgeNo,
        });

  return (
    <SaveDialog
      description={
        member
          ? `${member.name ?? "Staff member"} · ${member.email ?? ""}`
          : "Enter the email of their Barrels Login account. Create the account under Staff first if they don't have one."
      }
      onClose={onClose}
      save={save}
      submitLabel="Save"
      success="Staff member saved"
      title={member ? "Edit staff member" : "Add staff member"}
    >
      {member ? null : (
        <Field>
          <FieldLabel htmlFor={`${id}-email`}>Barrels Login email</FieldLabel>
          <Input
            autoComplete="off"
            id={`${id}-email`}
            onChange={(e) => setForm({ ...form, email: e.target.value })}
            required
            type="email"
            value={form.email}
          />
        </Field>
      )}
      <div className="flex flex-wrap gap-3">
        <Field className="w-56">
          <FieldLabel htmlFor={`${id}-role`}>Role</FieldLabel>
          <NativeSelect
            id={`${id}-role`}
            onChange={(e) => setForm({ ...form, role: e.target.value as Role })}
            value={form.role}
          >
            {Object.entries(ROLE_LABELS).map(([value, label]) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field className="w-32">
          <FieldLabel htmlFor={`${id}-badge`}>Badge no.</FieldLabel>
          <Input
            id={`${id}-badge`}
            maxLength={40}
            onChange={(e) => setForm({ ...form, badgeNo: e.target.value })}
            value={form.badgeNo}
          />
        </Field>
      </div>
      {choices.length > 1 ? (
        <Field className="w-72">
          <FieldLabel htmlFor={`${id}-contractor`}>Contractor</FieldLabel>
          <NativeSelect
            id={`${id}-contractor`}
            onChange={(e) => setForm({ ...form, contractorId: e.target.value })}
            value={form.contractorId}
          >
            {choices.map((contractor) => (
              <NativeSelectOption key={contractor.id} value={contractor.id}>
                {contractor.name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
      ) : null}
      {member ? (
        <ActiveCheckbox
          checked={form.active}
          id={`${id}-active`}
          onChange={(active) => setForm({ ...form, active })}
        />
      ) : null}
    </SaveDialog>
  );
}

function GrantDialog({
  buildings,
  onClose,
}: {
  buildings: JanitorialBuilding[];
  onClose: () => void;
}) {
  const id = useId();
  const [email, setEmail] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const toggle = (buildingId: number, on: boolean) => {
    const next = new Set(selected);
    if (on) next.add(buildingId);
    else next.delete(buildingId);
    setSelected(next);
  };

  return (
    <SaveDialog
      description="Supervisors see and manage only granted buildings. Buildings they already hold are skipped."
      onClose={onClose}
      save={() =>
        grantBuildings({ email: email.trim(), buildingIds: [...selected] })
      }
      submitLabel="Grant access"
      success="Access granted"
      title="Grant buildings"
    >
      <Field>
        <FieldLabel htmlFor={`${id}-email`}>Barrels Login email</FieldLabel>
        <Input
          autoComplete="off"
          id={`${id}-email`}
          onChange={(e) => setEmail(e.target.value)}
          required
          type="email"
          value={email}
        />
      </Field>
      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Buildings</legend>
        <div className="grid max-h-64 gap-2 overflow-y-auto rounded-lg border p-3 sm:grid-cols-2">
          {buildings
            .filter((building) => building.active)
            .map((building) => (
              <label
                className="flex items-center gap-2 text-sm"
                htmlFor={`${id}-b${building.id}`}
                key={building.id}
              >
                <DialogCheckbox
                  checked={selected.has(building.id)}
                  id={`${id}-b${building.id}`}
                  onCheckedChange={(value) =>
                    toggle(building.id, Boolean(value))
                  }
                />
                {building.name}
              </label>
            ))}
        </div>
      </fieldset>
    </SaveDialog>
  );
}
