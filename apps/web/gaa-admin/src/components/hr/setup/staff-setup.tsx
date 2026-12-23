"use client";
import type {
  GradeSetup,
  PolicyPublic,
  StaffSetup,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { hrApiErrorMessage } from "@/components/hr/api-error";
import { OrganisationChart } from "@/components/hr/setup/organisation-chart";
import { AccountActivation } from "@/components/users/account-activation";
import { CreateAccountDialog } from "@/components/users/create-account-dialog";
import {
  isStepUpRequired,
  STEP_UP_AGAIN_MESSAGE,
} from "@/components/users/superuser-action-error";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import { reportError } from "@/lib/report-error";
import { AddStaffForm } from "./add-staff-form";
import { CatalogueSetup } from "./catalogue-setup";
import { CreateGrade } from "./create-grade";
import {
  offboardStaff,
  readGrades,
  readPolicies,
  readStaff,
  recordBalance,
  saveGrade,
  savePolicy,
  saveStaff,
} from "./setup-api";

function StaffEditor({
  staff,
  grades,
  colleagues,
  onAdded,
  onSaved,
  organisationId,
}: {
  staff: StaffSetup;
  onAdded: (message: string) => void;
  organisationId?: string;
  grades: GradeSetup[];
  colleagues: StaffSetup[];
  onSaved: () => void;
}) {
  const fieldId = useId();
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmOffboard, setConfirmOffboard] = useState(false);
  const [selectedDepartment, setSelectedDepartment] = useState(
    staff.department_id
  );
  return (
    <details
      className="border-border rounded-lg border p-4"
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary className="cursor-pointer font-medium">
        {staff.name} · {staff.status}
      </summary>
      <p className="text-muted-foreground my-3 text-sm">
        <span>{staff.email}</span> ·{" "}
        {staff.email_verified ? "Email verified" : "Email verification pending"}
      </p>
      <p className="my-3 text-sm">
        Account: {staff.account_active ? "enabled" : "disabled"} · Staff access:{" "}
        {staff.registration_pending ? "approval needed" : "approved"} · HR
        details: {staff.employment_ready ? "ready" : "incomplete"}
      </p>
      <AccountActivation
        open={expanded}
        user={{ id: staff.user_id, email: staff.email }}
      />
      <Button onClick={onSaved} type="button" variant="outline">
        Refresh onboarding status
      </Button>
      {staff.registration_pending && (
        <div className="border-border bg-muted my-4 space-y-3 rounded-lg border p-4">
          <p className="font-medium">Registration awaiting approval</p>
          <p className="text-sm">
            Verify the employee’s identity, choose their department, grade and
            roles, then approve. Personnel details can be completed later.
          </p>
          {staff.email_verified ? null : (
            <p className="text-sm" role="note">
              This email address isn’t verified yet. You can still approve;
              confirm who the person is first.
            </p>
          )}
          <AddStaffForm
            defaultGradeId={staff.grade_id}
            email={staff.email}
            expectedUserId={staff.user_id}
            grades={grades}
            onDone={(result) => {
              onAdded(`Done. ${result.message}`);
              onSaved();
            }}
            onNotKnown={(text) => {
              onAdded(text);
              onSaved();
            }}
            organisationId={organisationId}
            submitLabel="Approve staff access"
          />
        </div>
      )}
      <form
        className="grid gap-4 md:grid-cols-2"
        onSubmit={async (event) => {
          event.preventDefault();
          setBusy(true);
          setMessage("");
          const form = new FormData(event.currentTarget);
          const grade = grades.find((item) => item.id === form.get("grade_id"));
          if (!grade) {
            setMessage("Choose a grade");
            setBusy(false);
            return;
          }
          try {
            await saveStaff(staff.user_id, {
              organisation_id: organisationId,
              department_id: grade.department_id,
              grade_id: grade.id,
              employee_number:
                String(form.get("employee_number") || "") || null,
              employment_type:
                String(form.get("employment_type") || "") || null,
              start_date: String(form.get("start_date") || "") || null,
              continuous_service_date:
                String(form.get("continuous_service_date") || "") || null,
              probation_end_date:
                String(form.get("probation_end_date") || "") || null,
              probation_completed_date:
                String(form.get("probation_completed_date") || "") || null,
              service_details_source:
                String(form.get("service_details_source") || "").trim() || null,
              supervisor_id: String(form.get("supervisor_id") || "") || null,
              mailbox_ready: form.get("mailbox_ready") === "on",
            });
            setMessage("Saved. Role assignments are unchanged.");
            onSaved();
          } catch (error) {
            setMessage(hrApiErrorMessage(error));
          } finally {
            setBusy(false);
          }
        }}
      >
        <label htmlFor={`${fieldId}-grade_id`}>
          Grade
          <select
            className="border-border bg-background block w-full rounded border p-2"
            defaultValue={staff.grade_id}
            id={`${fieldId}-grade_id`}
            name="grade_id"
            onChange={(event) =>
              setSelectedDepartment(
                grades.find((grade) => grade.id === event.target.value)
                  ?.department_id ?? ""
              )
            }
          >
            <option value="">Choose a grade</option>
            {grades
              .filter((g) => g.is_active)
              .map((g) => (
                <option key={g.id} value={g.id}>
                  {g.department_id} — {g.label}
                </option>
              ))}
          </select>
        </label>
        <label htmlFor={`${fieldId}-employee_number`}>
          Verified employee number
          <Input
            defaultValue={staff.employee_number ?? ""}
            id={`${fieldId}-employee_number`}
            name="employee_number"
          />
        </label>
        <label htmlFor={`${fieldId}-employment_type`}>
          Employment type
          <select
            className="border-border bg-background block w-full rounded border p-2"
            defaultValue={staff.employment_type ?? ""}
            id={`${fieldId}-employment_type`}
            name="employment_type"
          >
            <option value="">Not yet verified</option>
            {["FULL_TIME", "PART_TIME", "CONTRACT", "TEMPORARY"].map((type) => (
              <option key={type}>{type}</option>
            ))}
          </select>
        </label>
        <label htmlFor={`${fieldId}-supervisor_id`}>
          Supervisor
          <select
            className="border-border bg-background block w-full rounded border p-2"
            defaultValue={staff.supervisor_id ?? ""}
            id={`${fieldId}-supervisor_id`}
            name="supervisor_id"
          >
            <option value="">Not assigned</option>
            {colleagues
              .filter(
                (person) =>
                  person.user_id !== staff.user_id &&
                  person.employment_ready &&
                  person.department_id === selectedDepartment &&
                  person.account_active &&
                  person.status !== "inactive"
              )
              .map((person) => (
                <option key={person.user_id} value={person.user_id}>
                  {person.name}
                </option>
              ))}
          </select>
        </label>
        <label htmlFor={`${fieldId}-start_date`}>
          Start date
          <Input
            defaultValue={staff.start_date ?? ""}
            id={`${fieldId}-start_date`}
            name="start_date"
            type="date"
          />
        </label>
        <label htmlFor={`${fieldId}-continuous_service_date`}>
          Verified continuous service date
          <Input
            defaultValue={staff.continuous_service_date ?? ""}
            id={`${fieldId}-continuous_service_date`}
            name="continuous_service_date"
            type="date"
          />
        </label>
        <label htmlFor={`${fieldId}-probation_end_date`}>
          Recorded probation end date
          <Input
            defaultValue={staff.probation_end_date ?? ""}
            id={`${fieldId}-probation_end_date`}
            name="probation_end_date"
            type="date"
          />
        </label>
        <label htmlFor={`${fieldId}-probation_completed_date`}>
          Verified probation completion date
          <Input
            defaultValue={staff.probation_completed_date ?? ""}
            id={`${fieldId}-probation_completed_date`}
            name="probation_completed_date"
            type="date"
          />
        </label>
        <label htmlFor={`${fieldId}-service_details_source`}>
          HR source for service / probation facts
          <Input
            defaultValue={staff.service_details_source ?? ""}
            id={`${fieldId}-service_details_source`}
            maxLength={500}
            name="service_details_source"
          />
        </label>
        <p className="text-muted-foreground text-sm md:col-span-2">
          Record dates from verified HR documents. Expected probation end does
          not confirm completion. These facts do not calculate leave entitlement
          or pay.
        </p>
        <label
          className="flex items-center gap-2"
          htmlFor={`${fieldId}-mailbox_ready`}
        >
          <input
            defaultChecked={staff.mailbox_ready}
            id={`${fieldId}-mailbox_ready`}
            name="mailbox_ready"
            type="checkbox"
          />
          Work email inbox provisioned
        </label>
        <p className="text-muted-foreground text-sm md:col-span-2">
          Mailbox readiness does not enable or disable sign-in, verify email, or
          grant access. Use account setup above for activation. Save the details
          you have verified. HR requests require an employee number, employment
          type, and start date. Blank personnel fields preserve existing values.
        </p>
        <Button
          disabled={
            busy ||
            staff.status === "inactive" ||
            !grades.some((grade) => grade.is_active)
          }
          type="submit"
        >
          {busy ? "Saving…" : "Save staff setup"}
        </Button>
      </form>
      {message && (
        <p className="mt-3" role="status">
          {message}
        </p>
      )}
      <BalanceEditor userId={staff.user_id} />
      {confirmOffboard && (
        <p role="status">
          This revokes staff access and retains historical records.{" "}
          <Button onClick={() => setConfirmOffboard(false)} variant="outline">
            Cancel
          </Button>
        </p>
      )}
      <Button
        className="mt-4"
        disabled={busy || staff.status === "inactive"}
        onClick={async () => {
          if (!confirmOffboard) {
            setConfirmOffboard(true);
            return;
          }
          setBusy(true);
          try {
            const result = await offboardStaff(staff.user_id);
            setMessage(result.message ?? "Staff access ended");
            onSaved();
          } catch (error) {
            setMessage(hrApiErrorMessage(error));
          } finally {
            setBusy(false);
          }
        }}
        variant="destructive"
      >
        {confirmOffboard ? "Confirm ending staff access" : "End staff access"}
      </Button>
    </details>
  );
}

function BalanceEditor({ userId }: { userId: string }) {
  const fieldId = useId();
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <form
      className="border-border mt-4 grid gap-3 border-t pt-4 md:grid-cols-4"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        const form = new FormData(event.currentTarget);
        try {
          const result = await recordBalance(userId, {
            leave_type: form.get("leave_type"),
            balance: form.get("balance"),
            reason: form.get("reason"),
          });
          setMessage(result.message ?? "Saved");
        } catch (error) {
          setMessage(hrApiErrorMessage(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      <label htmlFor={`${fieldId}-leave_type`}>
        Leave type
        <select
          className="border-border bg-background block w-full rounded border p-2"
          id={`${fieldId}-leave_type`}
          name="leave_type"
        >
          {[
            "VACATION",
            "SICK",
            "CASUAL",
            "MATERNITY",
            "PATERNITY",
            "STUDY",
            "COMPASSIONATE",
            "PROFESSIONAL_APPOINTMENT",
            "BEREAVEMENT",
            "WITHOUT_PAY",
            "JURY_DUTY",
            "OTHER",
          ].map((type) => (
            <option key={type}>{type}</option>
          ))}
        </select>
      </label>
      <label htmlFor={`${fieldId}-balance`}>
        Verified balance (days)
        <Input
          id={`${fieldId}-balance`}
          max="9999"
          min="0"
          name="balance"
          required
          step="0.01"
          type="number"
        />
      </label>
      <label htmlFor={`${fieldId}-reason`}>
        Reason / source
        <Input
          id={`${fieldId}-reason`}
          maxLength={200}
          minLength={5}
          name="reason"
          required
        />
      </label>
      <Button disabled={busy} type="submit">
        {busy ? "Saving…" : "Record balance adjustment"}
      </Button>
      {message && (
        <p className="md:col-span-4" role="status">
          {message}
        </p>
      )}
    </form>
  );
}

function GradeEditor({
  grade,
  onSaved,
}: {
  grade: GradeSetup;
  onSaved: () => void;
}) {
  const fieldId = useId();
  const [message, setMessage] = useState("");
  return (
    <form
      className="border-border grid gap-3 rounded border p-4 md:grid-cols-3"
      onSubmit={async (event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        try {
          await saveGrade(grade.id, {
            ...grade,
            label: data.get("label"),
            rank: Number(data.get("rank")),
          });
          setMessage("Saved");
          onSaved();
        } catch (error) {
          setMessage(
            error instanceof Error ? error.message : "Unable to save grade"
          );
        }
      }}
    >
      <label htmlFor={`${fieldId}-label`}>
        Grade label
        <Input
          defaultValue={grade.label}
          id={`${fieldId}-label`}
          name="label"
          required
        />
      </label>
      <label htmlFor={`${fieldId}-rank`}>
        Seniority order
        <Input
          defaultValue={grade.rank}
          id={`${fieldId}-rank`}
          min={1}
          name="rank"
          required
          type="number"
        />
      </label>
      <Button type="submit">Save grade</Button>
      {message && <p role="status">{message}</p>}
    </form>
  );
}

function PolicyEditor({
  policy,
  onSaved,
}: {
  policy: PolicyPublic;
  onSaved: () => void;
}) {
  const fieldId = useId();
  const form = useRef<HTMLFormElement>(null);
  const [message, setMessage] = useState("");
  const stepUp = useStepUpRetry();
  // Letting people approve their own requests, or one person approve twice, needs a
  // fresh code. One retry after a good one, with the boxes as they stand then; a
  // second refusal is shown.
  const save = async (afterCode = false) => {
    if (!form.current) return;
    const data = new FormData(form.current);
    setMessage("");
    try {
      await savePolicy(policy.key, {
        allow_self_approval: data.get("self") === "on",
        require_distinct_approvers: data.get("distinct") === "on",
      });
      setMessage("Saved for future submissions");
      onSaved();
    } catch (error) {
      if (!isStepUpRequired(error))
        setMessage(
          error instanceof Error ? error.message : "Unable to save policy"
        );
      else if (afterCode) setMessage(STEP_UP_AGAIN_MESSAGE);
      else stepUp.ask(() => void save(true));
    }
  };
  // The prompt is a form of its own, so it sits beside this one, not inside it.
  return (
    <div className="border-border space-y-3 rounded border p-4">
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          stepUp.cancel();
          void save();
        }}
        ref={form}
      >
        <p className="font-medium">
          {policy.key === "cap"
            ? "CAP alerts"
            : policy.key.replaceAll(":", " · ").replaceAll("_", " ")}
        </p>
        <label className="flex gap-2" htmlFor={`${fieldId}-self`}>
          <input
            defaultChecked={policy.allow_self_approval}
            id={`${fieldId}-self`}
            name="self"
            type="checkbox"
          />
          Allow someone to approve their own request
        </label>
        {policy.key !== "cap" && (
          <label className="flex gap-2" htmlFor={`${fieldId}-distinct`}>
            <input
              defaultChecked={policy.require_distinct_approvers}
              id={`${fieldId}-distinct`}
              name="distinct"
              type="checkbox"
            />
            Require different people at each approval stage
          </label>
        )}
        <Button type="submit">Save policy</Button>
        {message && <p role="status">{message}</p>}
      </form>
      {stepUp.prompt}
    </div>
  );
}

export function StaffSetupManager({
  organisationId,
}: {
  organisationId?: string;
}) {
  const [unassigned, setUnassigned] = useState(false);
  const requestGeneration = useRef(0);
  const [staff, setStaff] = useState<StaffSetup[]>([]);
  const [colleagues, setColleagues] = useState<StaffSetup[]>([]);
  const [grades, setGrades] = useState<GradeSetup[]>([]);
  const [policies, setPolicies] = useState<PolicyPublic[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  // Kept here: the list reloads after Add staff and its form unmounts.
  const [added, setAdded] = useState("");
  const load = useCallback(async () => {
    const generation = ++requestGeneration.current;
    setLoading(true);
    try {
      const peopleRequest = readStaff(organisationId, unassigned);
      const colleaguesRequest =
        unassigned && organisationId
          ? readStaff(organisationId)
          : peopleRequest;
      const [people, bands, rules, employerStaff] = await Promise.all([
        peopleRequest,
        readGrades(organisationId),
        readPolicies(organisationId),
        colleaguesRequest,
      ]);
      if (generation !== requestGeneration.current) return;
      setStaff(people);
      setColleagues(employerStaff);
      setGrades(bands);
      setPolicies(rules);
      setError("");
    } catch (reason) {
      if (generation !== requestGeneration.current) return;
      reportError(reason, "hr-staff-setup");
      setError(
        reason instanceof Error ? reason.message : "Unable to load setup"
      );
    } finally {
      if (generation === requestGeneration.current) setLoading(false);
    }
  }, [organisationId, unassigned]);
  // An answer can come after the other list was chosen: what is on the screen is read again.
  const newestLoad = useRef(load);
  const reload = useCallback(() => newestLoad.current(), []);
  useEffect(() => {
    newestLoad.current = load;
    // load() catches, reports and shows its own errors.
    void load();
    return () => {
      requestGeneration.current++;
    };
  }, [load]);
  if (loading) return <p role="status">Loading staff setup…</p>;
  const told = added ? <p role="status">{added}</p> : null;
  if (error) {
    return (
      <div className="space-y-3">
        {told}
        <p role="alert">{error}</p>
        <Button onClick={load} type="button" variant="outline">
          Try again
        </Button>
      </div>
    );
  }
  return (
    <div className="space-y-6">
      {told}
      <p>
        Complete verified staff details here.{" "}
        <Link className="underline" href="/users">
          Manage accounts and individual role assignments
        </Link>
        .
      </p>
      <CreateAccountDialog
        onCreated={async () => {
          if (unassigned || !organisationId) await reload();
          else setUnassigned(true);
        }}
      />
      {organisationId && (
        <Button onClick={() => setUnassigned(!unassigned)} variant="outline">
          {unassigned
            ? "Show organisation staff"
            : "Show accounts awaiting employer assignment"}
        </Button>
      )}
      {unassigned && (
        <p>
          These accounts have no employer assigned. Saving their first
          department identifies their organisation; account creation alone does
          not.
        </p>
      )}
      <OrganisationChart staff={staff} />
      <CatalogueSetup onSaved={reload} organisationId={organisationId} />
      {grades.length === 0 && (
        <p role="alert">
          No grades are configured. Preview and import the missing reference
          data above before assigning staff.
        </p>
      )}
      {grades.length > 0 && !grades.some((grade) => grade.is_active) && (
        <p role="alert">
          All grades are inactive. An administrator must review grade activation
          before assigning staff.
        </p>
      )}
      {policies.length === 0 && (
        <p role="alert">
          Approval policies are missing. New HR submissions are blocked until
          policies are configured.
        </p>
      )}
      <div className="space-y-3">
        {staff.map((person) => (
          <StaffEditor
            colleagues={colleagues}
            grades={grades}
            key={JSON.stringify(person)}
            onAdded={setAdded}
            onSaved={reload}
            organisationId={organisationId}
            staff={person}
          />
        ))}
        {staff.length === 0 && (
          <p>No staff credentials have been issued yet.</p>
        )}
      </div>
      <h2 className="text-xl font-semibold">Grades</h2>
      <CreateGrade onSaved={reload} organisationId={organisationId} />
      {grades.map((grade) => (
        <GradeEditor grade={grade} key={grade.id} onSaved={reload} />
      ))}
      <h2 className="text-xl font-semibold">Approval policies</h2>
      <p className="text-muted-foreground">
        Changes apply to new submissions. Requests already in progress keep
        their original policy.
      </p>
      {policies.map((policy) => (
        <PolicyEditor key={policy.key} onSaved={reload} policy={policy} />
      ))}
    </div>
  );
}
