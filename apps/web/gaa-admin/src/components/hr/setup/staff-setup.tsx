"use client";
import type {
  GradeSetup,
  PolicyPublic,
  ResponseError,
  StaffSetup,
} from "@barrelsgd/api-client";
import { authGetOnboardingStatusQueryKey } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { hrApiErrorMessage } from "@/components/hr/api-error";
import { OrganisationChart } from "@/components/hr/setup/organisation-chart";
import { AccountActivation } from "@/components/users/account-activation";
import { CreateAccountDialog } from "@/components/users/create-account-dialog";
import { RetryNotice } from "@/components/users/pages-notice";
import {
  isStepUpRequired,
  STEP_UP_AGAIN_MESSAGE,
  twoStepProblem,
} from "@/components/users/superuser-action-error";
import { TwoStepNotice } from "@/components/users/two-step-notice";
import {
  endedAccess,
  ONLY_ON_SCREEN,
  onceMoreUnlessRefused,
  refusalOf,
} from "@/components/users/use-all-pages";
import { useStepUpRetry } from "@/components/users/use-step-up-retry";
import { invalidateKeys } from "@/lib/hr-invalidation";
import { reportError } from "@/lib/report-error";
import { AddStaffForm, isConflict } from "./add-staff-form";
import { CatalogueSetup } from "./catalogue-setup";
import { CreateGrade } from "./create-grade";
import { JobRolesPerson } from "./job-roles-person";
import { useJobRolesOn } from "./job-roles-switch";
import {
  JOB_ROLES_KEY,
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
  onSaved,
  organisationId,
  outOfDate,
  readAt,
}: {
  staff: StaffSetup;
  organisationId?: string;
  grades: GradeSetup[];
  colleagues: StaffSetup[];
  /** Reads the page again. True when that worked. */
  onSaved: () => Promise<boolean>;
  /** The last read failed, so a field can show something older than what is stored. */
  outOfDate: boolean;
  /** When the page was read last. A read that fails does not change it. */
  readAt: number;
}) {
  const fieldId = useId();
  // After a save the form starts anew with the read that follows. When that read fails, it
  // keeps what was typed, because that is what is stored now.
  const [revision, setRevision] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmOffboard, setConfirmOffboard] = useState(false);
  // The grade that is stored now, for both forms and for the words about a move. A save and an
  // approval are stored also when the page cannot be read after them, so they count until the
  // next good read.
  const [stored, setStored] = useState<{
    department: string;
    grade: string;
    readAt: number;
  } | null>(null);
  const now =
    stored?.readAt === readAt
      ? stored
      : { department: staff.department_id, grade: staff.grade_id };
  // Looked at when an answer arrives: a read can end while a save is under way.
  const lastRead = useRef(readAt);
  useEffect(() => {
    lastRead.current = readAt;
  }, [readAt]);
  const remember = (department: string, grade: string) =>
    setStored({ department, grade, readAt: lastRead.current });
  // A grade chosen here decides who can be the supervisor, until another grade is stored.
  const [chosen, setChosen] = useState<{
    department: string;
    grade: string;
    over: string;
  } | null>(null);
  const selectedDepartment =
    chosen?.over === now.grade ? chosen.department : now.department;
  const selectedGrade = chosen?.over === now.grade ? chosen.grade : now.grade;
  const jobRoles = useJobRolesOn();
  const queryClient = useQueryClient();
  // The activation panel has a status of its own, so the person's status is read again too.
  const readPerson = () => {
    void invalidateKeys(queryClient, [
      authGetOnboardingStatusQueryKey({ path: { user_id: staff.user_id } }),
    ]);
    return onSaved();
  };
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
      <Button onClick={() => void readPerson()} type="button" variant="outline">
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
            checkIn="HR Setup"
            defaultGradeId={now.grade}
            email={staff.email}
            expectedUserId={staff.user_id}
            expectedVersion={staff.version}
            grades={grades}
            key={now.grade}
            onDone={(result) => {
              toast.success(`${staff.name}: ${result.message}`);
              remember(result.department_id, result.grade_id);
              void readPerson();
            }}
            onNotKnown={(text) => {
              toast.error(text);
              void readPerson();
            }}
            onStale={(text) => {
              toast.error(text);
              void readPerson();
            }}
            organisationId={organisationId}
            submitLabel="Approve staff access"
            waits={outOfDate ? APPROVAL_WAITS : undefined}
          />
        </div>
      )}
      {/* React gives a field its first value only. The stored value is therefore the key of its
          field: when an approval or a colleague changes it, that field starts anew, and what is
          typed in the others stays. An old grade on the screen would undo the move. The form for
          approval above has the grade that is stored now as its key for the same reason. */}
      <form
        className="grid gap-4 md:grid-cols-2"
        key={revision}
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
          // The API ends the other roles of someone moved to another department.
          const moved =
            Boolean(now.department) && now.department !== grade.department_id;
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
              expected_version: staff.version,
            });
            toast.success(
              moved
                ? `${staff.name}: saved. The department was changed. Roles in this organisation end with a move, except ordinary staff access.`
                : `${staff.name}: saved.`
            );
            remember(grade.department_id, grade.id);
            if (await onSaved()) {
              setChosen(null);
              setRevision((current) => current + 1);
            }
          } catch (error) {
            setMessage(hrApiErrorMessage(error));
            // Somebody changed the person after this page was read: read it again.
            // What is typed stays, because each field has its stored value as its key.
            if (isConflict(error)) void readPerson();
          } finally {
            setBusy(false);
          }
        }}
      >
        <label htmlFor={`${fieldId}-grade_id`}>
          Grade
          <select
            className="border-border bg-background block w-full rounded border p-2"
            defaultValue={now.grade}
            id={`${fieldId}-grade_id`}
            key={now.grade}
            name="grade_id"
            onChange={(event) =>
              setChosen({
                department:
                  grades.find((grade) => grade.id === event.target.value)
                    ?.department_id ?? "",
                grade: event.target.value,
                over: now.grade,
              })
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
            key={staff.employee_number ?? ""}
            name="employee_number"
          />
        </label>
        <label htmlFor={`${fieldId}-employment_type`}>
          Employment type
          <select
            className="border-border bg-background block w-full rounded border p-2"
            defaultValue={staff.employment_type ?? ""}
            id={`${fieldId}-employment_type`}
            key={staff.employment_type ?? ""}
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
            key={staff.supervisor_id ?? ""}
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
            key={staff.start_date ?? ""}
            name="start_date"
            type="date"
          />
        </label>
        <label htmlFor={`${fieldId}-continuous_service_date`}>
          Verified continuous service date
          <Input
            defaultValue={staff.continuous_service_date ?? ""}
            id={`${fieldId}-continuous_service_date`}
            key={staff.continuous_service_date ?? ""}
            name="continuous_service_date"
            type="date"
          />
        </label>
        <label htmlFor={`${fieldId}-probation_end_date`}>
          Recorded probation end date
          <Input
            defaultValue={staff.probation_end_date ?? ""}
            id={`${fieldId}-probation_end_date`}
            key={staff.probation_end_date ?? ""}
            name="probation_end_date"
            type="date"
          />
        </label>
        <label htmlFor={`${fieldId}-probation_completed_date`}>
          Verified probation completion date
          <Input
            defaultValue={staff.probation_completed_date ?? ""}
            id={`${fieldId}-probation_completed_date`}
            key={staff.probation_completed_date ?? ""}
            name="probation_completed_date"
            type="date"
          />
        </label>
        <label htmlFor={`${fieldId}-service_details_source`}>
          HR source for service / probation facts
          <Input
            defaultValue={staff.service_details_source ?? ""}
            id={`${fieldId}-service_details_source`}
            key={staff.service_details_source ?? ""}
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
            key={String(staff.mailbox_ready)}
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
        {outOfDate && (
          <p className="text-sm md:col-span-2" role="note">
            {SAVE_WAITS}
          </p>
        )}
        <Button
          disabled={
            busy ||
            outOfDate ||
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
      {jobRoles && !staff.registration_pending && (
        <JobRolesPerson
          gradeId={selectedGrade}
          name={staff.name}
          open={expanded}
          saved={selectedGrade === now.grade}
          userId={staff.user_id}
        />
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
            toast.success(
              `${staff.name}: ${result.message ?? "Staff access ended"}`
            );
            void readPerson();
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
        setMessage("");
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
        setMessage("");
        try {
          const saved = await saveGrade(grade.id, {
            ...grade,
            label: data.get("label"),
            rank: Number(data.get("rank")),
          });
          // Labels repeat across departments, so the department comes with it.
          toast.success(
            `${saved.department_id} — ${saved.label}: grade saved.`
          );
          onSaved();
        } catch (error) {
          setMessage(hrApiErrorMessage(error));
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

function policyName({ key }: PolicyPublic): string {
  return key === "cap"
    ? "CAP alerts"
    : key.replaceAll(":", " · ").replaceAll("_", " ");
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
  const section = useRef<HTMLDivElement>(null);
  const stepUp = useStepUpRetry(section);
  const showsDistinct = policy.key !== "cap";
  // Refresh the checkbox defaults without replacing the focused save button.
  const fieldVersion = JSON.stringify(policy);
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
        require_distinct_approvers: showsDistinct
          ? data.get("distinct") === "on"
          : policy.require_distinct_approvers,
      });
      toast.success(`${policyName(policy)}: saved for future submissions.`);
      onSaved();
    } catch (error) {
      if (!isStepUpRequired(error)) setMessage(hrApiErrorMessage(error));
      else if (afterCode) setMessage(STEP_UP_AGAIN_MESSAGE);
      else stepUp.ask(() => void save(true));
    }
  };
  // The prompt is a form of its own, so it sits beside this one, not inside it.
  return (
    <div
      className="border-border space-y-3 rounded border p-4"
      ref={section}
      tabIndex={-1}
    >
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          stepUp.cancel();
          void save();
        }}
        ref={form}
      >
        <p className="font-medium">{policyName(policy)}</p>
        <label className="flex gap-2" htmlFor={`${fieldId}-self`}>
          <input
            defaultChecked={policy.allow_self_approval}
            id={`${fieldId}-self`}
            key={fieldVersion}
            name="self"
            type="checkbox"
          />
          Allow someone to approve their own request
        </label>
        {showsDistinct && (
          <label className="flex gap-2" htmlFor={`${fieldId}-distinct`}>
            <input
              defaultChecked={policy.require_distinct_approvers}
              id={`${fieldId}-distinct`}
              key={fieldVersion}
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

interface Setup {
  colleagues: StaffSetup[];
  grades: GradeSetup[];
  policies: PolicyPublic[];
  staff: StaffSetup[];
}

const SETUP_KEY = ["hr-staff-setup"] as const;
const LIST_HINT = "Show accounts awaiting employer assignment";
const APPROVAL_WAITS =
  "Approval waits until the page was read again, so that nobody is moved back. Select Try again above.";
const SAVE_WAITS =
  "Saving waits until the page was read again, so that nothing older is stored. Select Try again above; what you typed stays.";

/** One employer's staff, or the accounts that have none yet, with what their forms need. */
async function readSetup(
  organisationId: string | undefined,
  unassigned: boolean
): Promise<Setup> {
  const people = readStaff(organisationId, unassigned);
  const reads = [
    people,
    readGrades(organisationId),
    readPolicies(organisationId),
    unassigned && organisationId ? readStaff(organisationId) : people,
  ] as const;
  // A refusal ends the screen at once, also when another read never answers. Any other
  // failure waits for the rest, so that it does not hide a refusal behind it.
  const orRefusal = <T,>(read: Promise<T>): Promise<T> =>
    read.catch(async (reason: unknown) => {
      if (refusalOf(reason)) return Promise.reject(reason);
      const failures = (await Promise.allSettled(reads)).flatMap(
        (result): unknown[] =>
          result.status === "rejected" ? [result.reason] : []
      );
      return Promise.reject(failures.find(refusalOf) ?? reason);
    });
  const [staff, grades, policies, colleagues] = await Promise.all([
    orRefusal(reads[0]),
    orRefusal(reads[1]),
    orRefusal(reads[2]),
    orRefusal(reads[3]),
  ]);
  return { colleagues, grades, policies, staff };
}

const ONBOARDING_URL = "/api/v1/auth/onboarding/:user_id";
const ACCESS_ENDED = "Your account cannot see the staff list any more.";

/** What the screen keeps: the staff list and each person's onboarding status. */
function isScreenQuery(queryKey: readonly unknown[]): boolean {
  const [first] = queryKey;
  return (
    first === SETUP_KEY[0] ||
    (typeof first === "object" &&
      first !== null &&
      "url" in first &&
      first.url === ONBOARDING_URL)
  );
}

/**
 * The page is read again in the background after each change. A field of a person starts
 * anew when its stored value has changed, a grade or a policy when anything of it has; what
 * is typed elsewhere stays. A change can end after the other list was chosen: then that one
 * is read. After a failed read the details of a person can be typed but not saved, and nobody
 * can be approved, until a read succeeds. One refusal (401 or 403) of any read of the screen removes what it kept, the
 * dialog of a new account too, and says that access has ended; it shows again only after a
 * read succeeds. A refusal for want of the two-step sign-in removes nothing: it says how to
 * sign in.
 */
export function StaffSetupManager({
  organisationId,
}: {
  organisationId?: string;
}) {
  const queryClient = useQueryClient();
  const [unassigned, setUnassigned] = useState(false);
  const [ended, setEnded] = useState(false);
  const endedNow = useRef(false);
  const setup = useQuery<Setup, ResponseError>({
    ...ONLY_ON_SCREEN,
    queryKey: [...SETUP_KEY, organisationId ?? null, unassigned],
    queryFn: () => readSetup(organisationId, unassigned),
    retry: onceMoreUnlessRefused,
  });
  useEffect(() => {
    if (setup.error && !refusalOf(setup.error))
      reportError(setup.error, "hr-staff-setup");
  }, [setup.error]);
  useEffect(() => {
    if (setup.isSuccess && endedNow.current) {
      endedNow.current = false;
      setEnded(false);
    }
  }, [setup.isSuccess]);
  // The first refusal ends the screen; the read that follows it is not shown.
  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (
          event.type !== "updated" ||
          event.action.type !== "error" ||
          endedNow.current ||
          !endedAccess(event.action.error) ||
          !isScreenQuery(event.query.queryKey)
        )
          return;
        endedNow.current = true;
        queryClient.removeQueries({
          predicate: (query) => isScreenQuery(query.queryKey),
        });
        setEnded(true);
      }),
    [queryClient]
  );
  const problem = twoStepProblem(setup.error);
  const readAgain = async () => {
    // What a job suggests for a person depends on what was saved here.
    await invalidateKeys(queryClient, [SETUP_KEY, JOB_ROLES_KEY]);
    // A read that the next one cut short keeps the success of the one before, but is out of date.
    return queryClient
      .getQueryCache()
      .findAll({ queryKey: SETUP_KEY, type: "active" })
      .every(({ state }) => state.status === "success" && !state.isInvalidated);
  };
  return (
    <div className="space-y-6">
      <p>
        Complete verified staff details here.{" "}
        <Link className="underline" href="/users">
          Manage accounts and individual role assignments
        </Link>
        .
      </p>
      {!ended && (
        <CreateAccountDialog
          listHint={organisationId && !unassigned ? LIST_HINT : undefined}
          onCreated={() => void readAgain()}
        />
      )}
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
      {ended && <RetryNotice busy={false} message={ACCESS_ENDED} />}
      {!ended && setup.isPending && <p role="status">Loading staff setup…</p>}
      {!ended && problem && <TwoStepNotice problem={problem} reading />}
      {!ended && setup.isError && (setup.data || !problem) && (
        <RetryNotice
          busy={setup.isFetching}
          message={
            setup.data
              ? "The staff could not be read again, so this page may be out of date."
              : hrApiErrorMessage(setup.error, { reading: true })
          }
          onRetry={() => setup.refetch()}
        />
      )}
      {!ended && setup.data && (
        <SetupForms
          {...setup.data}
          onSaved={readAgain}
          organisationId={organisationId}
          outOfDate={setup.isError}
          readAt={setup.dataUpdatedAt}
        />
      )}
    </div>
  );
}

function SetupForms({
  colleagues,
  grades,
  onSaved,
  organisationId,
  outOfDate,
  policies,
  readAt,
  staff,
}: Setup & {
  onSaved: () => Promise<boolean>;
  organisationId?: string;
  outOfDate: boolean;
  readAt: number;
}) {
  return (
    <>
      <OrganisationChart staff={staff} />
      <CatalogueSetup onSaved={onSaved} organisationId={organisationId} />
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
            key={person.user_id}
            onSaved={onSaved}
            organisationId={organisationId}
            outOfDate={outOfDate}
            readAt={readAt}
            staff={person}
          />
        ))}
        {staff.length === 0 && (
          <p>No staff credentials have been issued yet.</p>
        )}
      </div>
      <h2 className="text-xl font-semibold">Grades</h2>
      <CreateGrade onSaved={onSaved} organisationId={organisationId} />
      {grades.map((grade) => (
        <GradeEditor
          grade={grade}
          key={JSON.stringify(grade)}
          onSaved={onSaved}
        />
      ))}
      <h2 className="text-xl font-semibold">Approval policies</h2>
      <p className="text-muted-foreground">
        Changes apply to new submissions. Requests already in progress keep
        their original policy.
      </p>
      {policies.map((policy) => (
        <PolicyEditor key={policy.key} onSaved={onSaved} policy={policy} />
      ))}
    </>
  );
}
