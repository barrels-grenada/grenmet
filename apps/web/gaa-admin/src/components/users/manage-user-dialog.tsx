"use client";

import type {
  RoleAssignmentScope,
  RolePublic,
  UserPublic,
  UserRoleAssignmentCreate,
  UserRoleAssignmentsPublic,
} from "@barrelsgd/api-client";
import {
  authGetOnboardingStatusQueryKey,
  authGetRoleAssignmentsQueryKey,
  authGetRoleAssignmentsQueryOptions,
  authGetUsersQueryKey,
  useAuthCreateRoleAssignment,
  useAuthDeleteRoleAssignment,
  useAuthGetRoleAssignments,
  useAuthUpdateUser,
  useHrGetHrEmployment,
  useHrListDepartments,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Alert, AlertDescription } from "@barrelsgd/ui/components/ui/alert";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Checkbox } from "@barrelsgd/ui/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@barrelsgd/ui/components/ui/dialog";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { NativeSelect } from "@barrelsgd/ui/components/ui/native-select";
import { Separator } from "@barrelsgd/ui/components/ui/separator";
import { useQueryClient } from "@tanstack/react-query";
import { ShieldMinus, UserRoundCog, X } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { hrApiErrorMessage } from "@/components/hr/api-error";
import { reportError } from "@/lib/report-error";

import { AccountActivation } from "./account-activation";
import { CmsAccessControl } from "./cms-access-control";
import { EmploymentSection } from "./employment-section";
import { OneChangeAtATime, useOneChange } from "./one-change";
import { SignInSetup } from "./sign-in-setup";
import {
  isStepUpRequired,
  notMadeMessage,
  REACTIVATE_STEP_UP_MESSAGE,
  STEP_UP_AGAIN_MESSAGE,
} from "./superuser-action-error";
import { useStepUpRetry } from "./use-step-up-retry";

/** Shown while the person has no department record: roles cannot be assigned yet. */
export const NO_EMPLOYMENT_NOTICE =
  "Put this person in a department first (Department & employment). Roles can only be assigned once they belong to an employer.";

function statusOf(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    return typeof error.status === "number" ? error.status : undefined;
  }
  return undefined;
}

/** True once the employment lookup has settled on "no record yet" (a 404). */
function isMissingEmployment(query: {
  error: unknown;
  isError: boolean;
  isFetching: boolean;
}): boolean {
  return !query.isFetching && query.isError && statusOf(query.error) === 404;
}

/** Why Assign is greyed out, or null when it is ready. */
function assignHintFor({
  expiryIsDate,
  hasNoEmployment,
  heldRoles,
  roleDepartment,
  roleScope,
  roleCount,
}: {
  expiryIsDate: boolean;
  hasNoEmployment: boolean;
  /** Whether it is known which roles the person has: until then a role could be given twice. */
  heldRoles: "error" | "pending" | "success";
  roleDepartment: string;
  roleScope: RoleAssignmentScope;
  roleCount: number;
}): string | null {
  if (hasNoEmployment) {
    return "Add a department record first, then assign a role.";
  }
  if (heldRoles === "pending") {
    return "Checking which roles this person has already.";
  }
  if (heldRoles === "error") {
    return "The roles this person has could not be loaded. Close this and open it again.";
  }
  if (!expiryIsDate) return "Choose a valid expiry date, or leave it empty.";
  if (roleCount === 0) return "Choose a role to enable Assign.";
  if (roleScope === "DEPARTMENT" && !roleDepartment) {
    return "Choose a department for the Department scope.";
  }
  return null;
}

/** A message in the Roles section; nothing when there is none. */
function RoleNotice({
  message,
  role,
  variant,
}: {
  message: string | null;
  role?: "alert";
  variant: "destructive" | "warning";
}) {
  if (!message) return null;
  return (
    <Alert role={role} variant={variant}>
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

/**
 * What to tell the person when a role assignment fails. A 4xx is a refusal with
 * a reason from the API; anything else is unexpected and is reported.
 */
function assignFailure(
  error: unknown,
  roleName: string
): { message: string; unexpected: boolean } {
  const status = statusOf(error);
  if (status !== undefined && status >= 400 && status < 500) {
    return {
      message: `${roleName} was not assigned: ${hrApiErrorMessage(error)}`,
      unexpected: false,
    };
  }
  return {
    message: `${roleName} was not assigned. Something went wrong; try again shortly.`,
    unexpected: true,
  };
}

/** The roles that count: an assignment that has ended can be given again. */
function heldRoleIdsOf(
  assignments: UserRoleAssignmentsPublic["data"]
): ReadonlySet<string> {
  return new Set(
    assignments.filter((a) => a.is_effective !== false).map((a) => a.role_id)
  );
}

/** An older list is still shown while it is read again: that counts as not known yet. */
function heldRolesState(query: {
  isFetching: boolean;
  status: "error" | "pending" | "success";
}) {
  return query.isFetching ? "pending" : query.status;
}

/** The expiry field is in UTC. Null when it holds no date, for example in the year 20270. */
function expiryOf(value: string): string | null {
  const time = Date.parse(`${value}Z`);
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function isEmptyOrDate(value: string): boolean {
  return value === "" || expiryOf(value) !== null;
}

/** One role as it is sent. Fixed when Assign is pressed: a retry sends the same again. */
interface RoleRequest {
  readonly body: UserRoleAssignmentCreate;
  readonly role: RolePublic;
}

/** What happened to one role in a batch: assigned, or refused with a message. */
type RoleOutcome =
  | { roleId: string; roleName: string; assigned: true }
  | { roleId: string; roleName: string; assigned: false; message: string };

/**
 * Per-role result of a batch. Successes and refusals are shown together, so a
 * refusal never hides the roles that were assigned.
 */
function RoleResults({ results }: { results: RoleOutcome[] }) {
  const assigned = results.filter((result) => result.assigned);
  const refused = results.filter((result) => !result.assigned);
  return (
    <div className="flex flex-col gap-2" data-slot="role-assign-results">
      {assigned.length > 0 ? (
        <Alert role="status" variant="info">
          <AlertDescription>
            Assigned: {assigned.map((result) => result.roleName).join(", ")}.
          </AlertDescription>
        </Alert>
      ) : null}
      {refused.length > 0 ? (
        <Alert variant="destructive">
          <AlertDescription>
            <ul className="list-disc space-y-1 pl-4">
              {refused.map((result) => (
                <li key={result.roleId}>
                  {result.assigned ? null : result.message}
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

/**
 * The dialog session is this user with the dialog open (null when closed).
 * When it changes, `reset` runs once during render, the React pattern for
 * state that follows a prop. The returned ref holds a new token per session,
 * so a batch that started earlier can tell it is stale. `end` runs when a
 * session is over.
 */
function useDialogSession(
  open: boolean,
  userId: string,
  reset: () => void,
  end: () => void
) {
  const sessionKey = open ? userId : null;
  const [key, setKey] = useState(sessionKey);
  if (key !== sessionKey) {
    setKey(sessionKey);
    reset();
  }
  const ref = useRef<{ key: string | null }>({ key: null });
  useLayoutEffect(() => {
    ref.current = { key: sessionKey };
    return () => {
      ref.current = { key: null };
      end();
    };
  }, [sessionKey, end]);
  return ref;
}

interface ManageUserDialogProps {
  onOpenChange?: (open: boolean) => void;
  /** Controlled open state. When provided, the built-in trigger is hidden. */
  open?: boolean;
  roles: RolePublic[];
  user: UserPublic;
}

export function ManageUserDialog(props: ManageUserDialogProps) {
  return (
    <OneChangeAtATime>
      <ManageUser {...props} />
    </OneChangeAtATime>
  );
}

function ManageUser({
  user,
  roles,
  open: controlledOpen,
  onOpenChange,
}: ManageUserDialogProps) {
  const actor = useSessionUser();
  const isSuperuser = actor?.is_superuser === true;
  const queryClient = useQueryClient();
  const [internalOpen, setInternalOpen] = useState(false);
  const [selectedRoleIds, setSelectedRoleIds] = useState<string[]>([]);
  const [roleScope, setRoleScope] = useState<RoleAssignmentScope>("SELF");
  const [roleDepartment, setRoleDepartment] = useState("");
  const [roleExpiry, setRoleExpiry] = useState("");
  const [roleResults, setRoleResults] = useState<RoleOutcome[] | null>(null);

  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : internalOpen;
  const setOpen = (next: boolean) => {
    if (!isControlled) setInternalOpen(next);
    onOpenChange?.(next);
  };

  const roleList = useRef<HTMLFieldSetElement>(null);
  const stepUp = useStepUpRetry(roleList);

  // A batch belongs to the session it started in: this user, with the dialog
  // open. Closing the dialog or changing user clears the selection, and a batch
  // that finishes after that must not change the screen. A change still waiting
  // for its code ends too.
  const sessionRef = useDialogSession(
    open,
    user.id,
    () => {
      setSelectedRoleIds([]);
      setRoleScope("SELF");
      setRoleDepartment("");
      setRoleExpiry("");
      setRoleResults(null);
    },
    stepUp.cancel
  );

  // The dialog can close, or show somebody else, while the request or the code check
  // is in flight.
  function askForSession(
    session: typeof sessionRef.current,
    retry: () => Promise<void>
  ) {
    if (session !== sessionRef.current) {
      toast.info(notMadeMessage(user.username));
      return;
    }
    stepUp.ask(() => (session === sessionRef.current ? retry() : undefined));
  }

  const assignmentsQuery = useAuthGetRoleAssignments(
    { query: { user_id: user.id } },
    { query: { enabled: open } }
  );
  const assignments = assignmentsQuery.data?.data ?? [];
  const rolesById = new Map(roles.map((r) => [r.id, r]));
  const heldRoleIds = heldRoleIdsOf(assignments);
  const assignableRoles = roles.filter((r) => !heldRoleIds.has(r.id));
  // Read right before sending: a role can leave the list while a code is asked for.
  const offeredIds = useRef<readonly string[]>([]);
  useLayoutEffect(() => {
    offeredIds.current = roles.map((r) => r.id);
  });
  // Only roles the admin can still see and tick are ever sent.
  const selectedRoles = assignableRoles.filter((r) =>
    selectedRoleIds.includes(r.id)
  );

  const assignMutation = useAuthCreateRoleAssignment();
  const revokeMutation = useAuthDeleteRoleAssignment();
  const updateUserMutation = useAuthUpdateUser();
  // One change at a time, and what is shown is what is sent.
  const { locked, start } = useOneChange();

  const departmentsQuery = useHrListDepartments(
    {},
    {
      query: { enabled: open },
    }
  );
  const departments = departmentsQuery.data?.data ?? [];
  // 404 (no record yet) is expected — retry:false so it doesn't refetch.
  const employmentQuery = useHrGetHrEmployment(
    { path: { user_id: user.id } },
    {
      query: { enabled: open, retry: false },
    }
  );

  // A 404 means "no employment record yet" (expected); other failures are not
  // treated as a missing record, so a network blip does not block assigning.
  const hasNoEmployment = isMissingEmployment(employmentQuery);

  const expiryIsDate = isEmptyOrDate(roleExpiry);
  const assignHint = assignHintFor({
    expiryIsDate,
    hasNoEmployment,
    heldRoles: heldRolesState(assignmentsQuery),
    roleDepartment,
    roleScope,
    roleCount: selectedRoles.length,
  });

  async function refresh() {
    await queryClient.invalidateQueries({
      queryKey: authGetRoleAssignmentsQueryKey({
        query: {
          user_id: user.id,
        },
      }),
    });
  }

  function toggleRole(roleId: string, checked: boolean) {
    setRoleResults(null);
    setSelectedRoleIds((current) => {
      if (!checked) return current.filter((id) => id !== roleId);
      return current.includes(roleId) ? current : [...current, roleId];
    });
  }

  function requestFor(role: RolePublic): RoleRequest {
    return {
      body: {
        user_id: user.id,
        role_id: role.id,
        organisation_id: employmentQuery.data?.organisation_id,
        scope: isSuperuser ? roleScope : "SELF",
        department_id:
          isSuperuser && roleScope === "DEPARTMENT" ? roleDepartment : null,
        effective_to: expiryOf(roleExpiry),
      },
      role,
    };
  }

  /** Sends one role and returns its outcome. */
  async function assignOne({ body, role }: RoleRequest): Promise<RoleOutcome> {
    try {
      await assignMutation.mutateAsync({ body });
      return { roleId: role.id, roleName: role.name, assigned: true };
    } catch (error) {
      // The batch handles this one: it asks for the code and tries again.
      if (isStepUpRequired(error)) throw error;
      const failure = assignFailure(error, role.name);
      if (failure.unexpected) reportError(error, "hr-role-assign");
      return {
        roleId: role.id,
        roleName: role.name,
        assigned: false,
        message: failure.message,
      };
    }
  }

  /** One call per role; stops at the first step-up refusal, which hits them all. */
  async function assignBatch(requests: RoleRequest[]) {
    const outcomes: RoleOutcome[] = [];
    for (const [index, request] of requests.entries()) {
      try {
        outcomes.push(await assignOne(request));
      } catch (error) {
        if (!isStepUpRequired(error)) throw error;
        return { outcomes, refused: requests.slice(index) };
      }
    }
    return { outcomes, refused: [] };
  }

  /** The person's roles as they are now, or null when they cannot be read. */
  async function readHeldRoleIds(): Promise<ReadonlySet<string> | null> {
    const list = authGetRoleAssignmentsQueryOptions({
      query: { user_id: user.id },
    });
    try {
      // Not an answer that was on its way already: it can be older than the change of
      // somebody else.
      await queryClient.cancelQueries({ queryKey: list.queryKey });
      const { data } = await queryClient.fetchQuery({ ...list, staleTime: 0 });
      return heldRoleIdsOf(data);
    } catch (error) {
      reportError(error, "hr-role-assign-check");
      return null;
    }
  }

  /**
   * Leaves out the roles that must not go out now. The API takes a second assignment of
   * the same role, and revoking one of the two would leave the access in place. Somebody
   * else can have given the role since the list was drawn, or while a code was asked for.
   */
  async function checkRequests(requests: RoleRequest[]) {
    const held = await readHeldRoleIds();
    function whyNot(roleId: string): string | null {
      if (!held) return "the roles this person has could not be checked.";
      if (held.has(roleId)) return "this person has it already.";
      return offeredIds.current.includes(roleId)
        ? null
        : "it is no longer on the list of roles.";
    }
    const leftOut: RoleOutcome[] = [];
    const wanted: RoleRequest[] = [];
    for (const request of requests) {
      const { id, name } = request.role;
      const why = whyNot(id);
      if (why === null) wanted.push(request);
      else {
        leftOut.push({
          roleId: id,
          roleName: name,
          assigned: false,
          message: `${name} was not assigned: ${why}`,
        });
      }
    }
    // With the list unread they stay ticked, for another try.
    return { leftOut, unticked: held ? leftOut : [], wanted };
  }

  /**
   * Shows what happened to a batch. The requests are already sent: when the dialog was
   * closed meanwhile, a toast says what was not assigned. `settled` leaves the selection.
   */
  function showOutcomes(
    session: typeof sessionRef.current,
    all: RoleOutcome[],
    settled: RoleOutcome[],
    waiting: boolean
  ) {
    if (session !== sessionRef.current) {
      const problems = all.flatMap((o) => (o.assigned ? [] : [o.message]));
      if (problems.length > 0) {
        toast.error(`${user.username}: ${problems.join(" ")}`);
      }
      return;
    }
    const gone = new Set(settled.map((outcome) => outcome.roleId));
    setSelectedRoleIds((current) => current.filter((id) => !gone.has(id)));
    if (!waiting && all.every((outcome) => outcome.assigned)) {
      // Full success: one toast, no inline copy.
      setRoleResults(null);
      toast.success(
        `Assigned ${all.map((outcome) => outcome.roleName).join(", ")} to ${user.username}`
      );
    } else if (all.length > 0) {
      // Partial failure: the successes stay visible beside the refusals.
      setRoleResults(all);
    }
  }

  /**
   * Sends each request, one call at a time. A refusal on one role does not stop the
   * others; every outcome is shown. Roles that were assigned leave the selection;
   * refused ones stay ticked so the admin can retry or untick them. When a fresh code
   * is needed it asks once, and then sends exactly the refused requests again.
   */
  async function sendRoles(
    requests: RoleRequest[],
    earlier: RoleOutcome[] = [],
    afterStepUp = false
  ): Promise<void> {
    const session = sessionRef.current;
    setRoleResults(earlier.length > 0 ? earlier : null);
    const { leftOut, unticked, wanted } = await checkRequests(requests);
    const { outcomes, refused } = await assignBatch(wanted);
    const all = [...earlier, ...leftOut, ...outcomes];
    const assigned = outcomes.filter((outcome) => outcome.assigned);
    const settled = [...assigned, ...unticked];
    showOutcomes(session, all, settled, refused.length > 0);
    if (refused.length > 0) {
      if (afterStepUp) toast.error(STEP_UP_AGAIN_MESSAGE);
      else askForSession(session, () => sendRoles(refused, all, true));
    }
    if (assigned.length > 0) {
      try {
        await refresh();
      } catch (error) {
        reportError(error, "hr-role-assign-refresh");
      }
    }
  }

  async function revoke(
    assignmentId: string,
    roleName: string,
    afterStepUp = false
  ) {
    const session = sessionRef.current;
    try {
      await revokeMutation.mutateAsync({
        path: { assignment_id: assignmentId },
      });
    } catch (error) {
      if (isStepUpRequired(error)) {
        if (afterStepUp) toast.error(STEP_UP_AGAIN_MESSAGE);
        else askForSession(session, () => revoke(assignmentId, roleName, true));
        return;
      }
      reportError(error, "hr-role-revoke");
      toast.error(`Could not revoke ${roleName}. Try again.`);
      return;
    }
    await refresh();
    toast.success(`Revoked ${roleName} from ${user.username}`);
  }

  async function toggleActive(afterStepUp = false) {
    const session = sessionRef.current;
    try {
      await updateUserMutation.mutateAsync({
        path: { user_id: user.id },
        body: { is_active: !user.is_active },
      });
    } catch (error) {
      if (isStepUpRequired(error)) {
        // A second refusal after a good code is the console-only case (#3453).
        if (afterStepUp) toast.error(REACTIVATE_STEP_UP_MESSAGE);
        else askForSession(session, () => toggleActive(true));
        return;
      }
      reportError(error, "hr-account-toggle");
      toast.error("Could not change the account. Try again.");
      return;
    }
    await queryClient.invalidateQueries({
      queryKey: authGetUsersQueryKey({}),
    });
    await queryClient.invalidateQueries({
      queryKey: authGetOnboardingStatusQueryKey({ path: { user_id: user.id } }),
    });
    toast.success(
      `${user.username} ${user.is_active ? "deactivated" : "reactivated"}`
    );
  }

  return (
    <Dialog onOpenChange={setOpen} open={open}>
      {isControlled ? null : (
        <DialogTrigger
          render={<Button size="sm" type="button" variant="outline" />}
        >
          <UserRoundCog data-icon="inline-start" />
          Manage
        </DialogTrigger>
      )}
      <DialogContent className="max-h-[90dvh] max-w-[calc(100vw-1rem)] overflow-y-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            {user.first_name} {user.last_name}
          </DialogTitle>
          <DialogDescription>
            @{user.username} — roles and account access.
          </DialogDescription>
        </DialogHeader>

        {/* One column on phones; md and up, two columns in reading order
            (account | CMS, then employment | roles), so tab order matches.
            Employment comes first because a role can only be assigned to a
            person who already belongs to a department. */}
        <div
          className="grid gap-6 md:grid-cols-2 md:gap-x-8"
          data-slot="manage-user-sections"
        >
          <div className="min-w-0">
            <AccountActivation open={open} user={user} />
            <SignInSetup open={open} user={user} />
          </div>
          <div className="min-w-0">
            <CmsAccessControl key={user.id} open={open} user={user} />
          </div>
          <div className="min-w-0">
            <EmploymentSection
              currentEmployment={employmentQuery.data}
              departments={departments}
              isFetching={
                employmentQuery.isFetching || departmentsQuery.isFetching
              }
              open={open}
              user={user}
            />
          </div>

          <div
            className="flex min-w-0 flex-col gap-3"
            data-slot="manage-user-roles"
          >
            <span className="text-sm font-medium">Roles</span>
            <RoleNotice
              message={hasNoEmployment ? NO_EMPLOYMENT_NOTICE : null}
              variant="warning"
            />
            {!isSuperuser && (
              <p className="text-muted-foreground text-sm">
                You may grant ordinary staff self-service within your active
                department. Managers, supervisors and special duties are
                appointed by a system administrator. Delegated access ends when
                your authority ends.
              </p>
            )}
            {assignments.length === 0 && !assignmentsQuery.isLoading ? (
              <span className="text-muted-foreground text-sm">
                No roles assigned.
              </span>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {assignments.map((assignment) => {
                const role = rolesById.get(assignment.role_id);
                return (
                  <Badge
                    className="h-auto max-w-full min-w-0 text-left break-words whitespace-normal"
                    key={assignment.id}
                    variant="secondary"
                  >
                    {role?.name ?? assignment.role_id} · {assignment.scope}
                    {assignment.is_effective === false ? " · inactive" : ""}
                    {assignment.authority_assignment_id ? " · delegated" : ""}
                    {assignment.department_id
                      ? ` / ${assignment.department_id}`
                      : ""}
                    {assignment.effective_to
                      ? ` · ends ${assignment.effective_to}`
                      : ""}
                    <button
                      aria-label={`Revoke ${role?.name ?? "role"}`}
                      className="hover:text-destructive ml-1 rounded-sm"
                      disabled={locked}
                      onClick={() =>
                        start(() => revoke(assignment.id, role?.name ?? "role"))
                      }
                      type="button"
                    >
                      <X className="size-3" />
                    </button>
                  </Badge>
                );
              })}
            </div>
            {isSuperuser && (
              <label className="space-y-1 text-sm" htmlFor="assignment-scope">
                Assignment scope
                <NativeSelect
                  aria-label="Assignment scope"
                  disabled={locked}
                  id="assignment-scope"
                  onChange={(event) => {
                    const value = event.target.value;
                    if (
                      value === "SELF" ||
                      value === "DEPARTMENT" ||
                      value === "ALL"
                    ) {
                      setRoleScope(value);
                      setRoleResults(null);
                    }
                  }}
                  value={roleScope}
                >
                  <option value="SELF">Self</option>
                  <option value="DEPARTMENT">Department</option>
                  <option value="ALL">All departments</option>
                </NativeSelect>
              </label>
            )}
            {isSuperuser && roleScope === "DEPARTMENT" && (
              <NativeSelect
                aria-label="Assignment department"
                disabled={locked}
                onChange={(event) => {
                  setRoleDepartment(event.target.value);
                  setRoleResults(null);
                }}
                value={roleDepartment}
              >
                <option value="">Choose department</option>
                {departments.map((department) => (
                  <option key={department.id} value={department.id}>
                    {department.name}
                  </option>
                ))}
              </NativeSelect>
            )}
            <label className="space-y-1 text-sm" htmlFor="assignment-expiry">
              Access expires at (UTC, optional)
              <Input
                aria-invalid={!expiryIsDate}
                aria-label="Access expiry"
                disabled={locked}
                id="assignment-expiry"
                max="9999-12-31T23:59"
                onChange={(event) => setRoleExpiry(event.target.value)}
                type="datetime-local"
                value={roleExpiry}
              />
            </label>
            {roleResults ? <RoleResults results={roleResults} /> : null}
            {stepUp.prompt}
            <fieldset
              className="flex flex-col gap-2"
              data-slot="role-checkboxes"
              ref={roleList}
              tabIndex={-1}
            >
              <legend className="text-sm font-medium">Roles to add</legend>
              {assignableRoles.length === 0 ? (
                <span className="text-muted-foreground text-sm">
                  No roles left to add.
                </span>
              ) : null}
              {assignableRoles.map((r) => (
                <label className="flex items-center gap-2 text-sm" key={r.id}>
                  <Checkbox
                    checked={selectedRoleIds.includes(r.id)}
                    disabled={locked}
                    onCheckedChange={(checked) => toggleRole(r.id, checked)}
                  />
                  {r.name}
                </label>
              ))}
            </fieldset>
            <div className="flex items-center justify-end gap-2">
              <Button
                aria-describedby={assignHint ? "assign-hint" : undefined}
                disabled={assignHint !== null || locked}
                onClick={() => {
                  roleList.current?.focus();
                  start(() => sendRoles(selectedRoles.map(requestFor)));
                }}
                size="sm"
                type="button"
                variant="outline"
              >
                Assign
              </Button>
            </div>
            {assignHint ? (
              <p className="text-muted-foreground text-sm" id="assign-hint">
                {assignHint}
              </p>
            ) : null}
          </div>

          <div className="md:col-span-2">
            <Separator />
            {isSuperuser && (
              <DialogFooter>
                <Button
                  disabled={locked}
                  onClick={() => start(() => toggleActive())}
                  type="button"
                  variant={user.is_active ? "destructive" : "default"}
                >
                  <ShieldMinus data-icon="inline-start" />
                  {user.is_active ? "Deactivate account" : "Reactivate account"}
                </Button>
              </DialogFooter>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
