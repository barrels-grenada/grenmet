"use client";

import type {
  RoleAssignmentScope,
  RolePublic,
  UserPublic,
  UserRoleAssignmentCreate,
  UserRoleAssignmentsPublic,
} from "@barrelsgd/api-client";
import {
  authGetRoleAssignments,
  authGetRoleAssignmentsQueryKey,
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
import type { Dispatch, ReactNode, SetStateAction } from "react";
import { useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { hrApiErrorMessage } from "@/components/hr/api-error";
import {
  invalidateAfterAccountChange,
  invalidateKeys,
} from "@/lib/hr-invalidation";
import { reportError } from "@/lib/report-error";

import { AccountActivation } from "./account-activation";
import {
  ClosedAccountNotice,
  isClosedByOwner,
  isDeletedForGood,
  RESTORE_CLOSED_LABEL,
  restoredClosing,
} from "./closed-account-notice";
import { CmsAccessControl } from "./cms-access-control";
import { EmploymentSection } from "./employment-section";
import { OneChangeAtATime, useOneChange } from "./one-change";
import { RetryNotice } from "./pages-notice";
import { SignInSetup } from "./sign-in-setup";
import { SignalCmsAccess } from "./signal-cms";
import {
  isRefusal,
  isStepUpRequired,
  notKnownMessage,
  notMadeMessage,
  REACTIVATE_STEP_UP_MESSAGE,
  STEP_UP_AGAIN_MESSAGE,
  twoStepProblem,
} from "./superuser-action-error";
import type { Refusal } from "./use-all-pages";
import {
  onceMoreUnlessRefused,
  refusalOf,
  rememberUser,
  STAFF_LIST_OPTIONS,
} from "./use-all-pages";
import { useDateField } from "./use-date-field";
import { useStepUpRetry } from "./use-step-up-retry";

function accountActionLabel(user: UserPublic): string {
  if (user.is_active) return "Deactivate account";
  return isClosedByOwner(user) ? RESTORE_CLOSED_LABEL : "Reactivate account";
}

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
    return "The roles this person has could not be loaded. Load them again first.";
  }
  if (!expiryIsDate)
    return "Finish the expiry with a valid date and time, or clear it.";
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
  if (isRefusal(error)) {
    return {
      message: `${roleName} was not assigned: ${hrApiErrorMessage(error)}`,
      unexpected: false,
    };
  }
  return {
    message: notKnownMessage(`${roleName} was assigned`, "the person's roles"),
    unexpected: true,
  };
}

type Assignments = UserRoleAssignmentsPublic["data"];

/** Its own end has passed: it never counts again. */
function hasEnded({
  effective_to: end,
  is_effective: counts,
}: Assignments[number]): boolean {
  if (counts !== false || !end) return false;
  return Date.parse(end) <= Date.now();
}

/**
 * The roles that a person has, or gets back by themselves. A deactivated account, an
 * ended employment or a delegation whose authority ended only suspends an assignment: a
 * second one would stand beside it later.
 */
function heldRoleIdsOf(assignments: Assignments): ReadonlySet<string> {
  return new Set(assignments.filter((a) => !hasEnded(a)).map((a) => a.role_id));
}

/**
 * A tick goes with its role when the list shows that the person has it. Otherwise it
 * would be back by itself after a revoke, and go out with the next role.
 */
function forgetHeldTicks(
  ticked: string[],
  held: ReadonlySet<string>,
  setTicked: Dispatch<SetStateAction<string[]>>
) {
  if (!ticked.some((id) => held.has(id))) return;
  // From the newest ticks, not from these: when the dialog changes to somebody else,
  // they are emptied in the same pass.
  setTicked((current) => current.filter((id) => !held.has(id)));
}

/** The answer is missing: the role can have been assigned all the same. */
function isUnknown(outcome: RoleOutcome): boolean {
  return !outcome.assigned && outcome.unknown === true;
}

/** Says which roles went through, or null when none did. */
function givenLine(outcomes: RoleOutcome[], username: string): string | null {
  const given = outcomes.filter((o) => o.assigned).map((o) => o.roleName);
  return given.length > 0
    ? `Assigned ${given.join(", ")} to ${username}`
    : null;
}

/** Why a role that the list calls inactive is not among the roles to add. */
function InactiveRoleNote({ assignments }: { assignments: Assignments }) {
  const waits = assignments.some(
    (a) => a.is_effective === false && !hasEnded(a)
  );
  return waits ? (
    <p className="text-muted-foreground text-sm">
      An inactive role can come back by itself, so it is not offered again. To
      give it anew, revoke it first.
    </p>
  ) : null;
}

/** An older list is still shown while it is read again: that counts as not known yet. */
function heldRolesState(query: {
  isFetching: boolean;
  status: "error" | "pending" | "success";
}) {
  return query.isFetching ? "pending" : query.status;
}

/** A retry without an earlier list is pending again: its notice and its button stay. */
function couldNotRead(query: {
  isError: boolean;
  isFetched: boolean;
  isPending: boolean;
}): boolean {
  return query.isError || (query.isPending && query.isFetched);
}

/** The expiry field is in UTC, and null is "no end": a value that is no date throws. */
function expiryOf(value: string): string | null {
  return value === "" ? null : new Date(`${value}Z`).toISOString();
}

/** False for a date typed in part, and for one like the year 20270. */
function isEmptyOrDate(value: string, unfinished: boolean): boolean {
  if (unfinished) return false;
  return value === "" || !Number.isNaN(Date.parse(`${value}Z`));
}

/** One role as it is sent. Fixed when Assign is pressed: a retry sends the same again. */
interface RoleRequest {
  readonly body: UserRoleAssignmentCreate;
  readonly role: RolePublic;
}

/**
 * What happened to one role in a batch: assigned, or not, with a message. `done` when
 * there is nothing left to try: the role leaves the selection.
 */
type RoleOutcome =
  | { roleId: string; roleName: string; assigned: true }
  | {
      roleId: string;
      roleName: string;
      assigned: false;
      done?: boolean;
      message: string;
      unknown?: boolean;
    };

/** Never says that no role is left when some roles were not loaded. */
function RoleListState({
  empty,
  incomplete,
}: {
  empty: boolean;
  incomplete?: boolean;
}) {
  if (incomplete) {
    return (
      <p className="text-sm" role="alert">
        Some roles may be missing.
      </p>
    );
  }
  return empty ? (
    <span className="text-muted-foreground text-sm">No roles left to add.</span>
  ) : null;
}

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
  /** What the page behind this dialog has to say while nobody can reach it. */
  notices?: ReactNode;
  onOpenChange?: (open: boolean) => void;
  /** The look before a role is sent was refused. The page hears of every other read itself. */
  onRefusal?: (refusal: Refusal) => void;
  /** Controlled open state. When provided, the built-in trigger is hidden. */
  open?: boolean;
  roles: RolePublic[];
  rolesIncomplete?: boolean;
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
  notices,
  user,
  roles,
  rolesIncomplete,
  open: controlledOpen,
  onOpenChange,
  onRefusal,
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
  const expiryField = useDateField();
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
      expiryField.reset();
      setRoleResults(null);
    },
    stepUp.leave
  );

  /**
   * A change was refused for want of a fresh code. Asks for one, once. The dialog can
   * close, or show somebody else, while the request is on its way or waits for its code:
   * then a toast says for whom it was not made, and `what` it was where that needs saying.
   */
  function refused(
    session: typeof sessionRef.current,
    retry: () => Promise<void>,
    {
      afterStepUp,
      again = STEP_UP_AGAIN_MESSAGE,
      given = null,
      what,
    }: {
      afterStepUp: boolean;
      again?: string;
      /** What went through before it. The line that says so closes with the dialog. */
      given?: string | null;
      what?: string;
    }
  ) {
    const notMade = notMadeMessage(
      what ? `${user.username} (${what})` : user.username
    );
    if (session !== sessionRef.current) toast.info(notMade);
    else if (afterStepUp) toast.error(again);
    else {
      stepUp.ask(() => (session === sessionRef.current ? retry() : undefined), {
        notMade: given ? `${given}. ${notMade}` : notMade,
      });
    }
  }

  // Read again each time Manage is opened: the table can be a minute old.
  const assignmentsQuery = useAuthGetRoleAssignments(
    { query: { user_id: user.id } },
    {
      query: {
        ...STAFF_LIST_OPTIONS,
        enabled: open,
        retry: onceMoreUnlessRefused,
      },
    }
  );
  const assignments = assignmentsQuery.data?.data ?? [];
  const rolesById = new Map(roles.map((r) => [r.id, r]));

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

  const heldRoleIds = heldRoleIdsOf(assignments);
  forgetHeldTicks(selectedRoleIds, heldRoleIds, setSelectedRoleIds);
  const assignableRoles = roles.filter((r) => !heldRoleIds.has(r.id));
  // Only roles the admin can still see and tick are ever sent.
  const selectedRoles = assignableRoles.filter((r) =>
    selectedRoleIds.includes(r.id)
  );
  // Read right before sending: a role can lose its tick, or its place in the list, while
  // a code is asked for.
  const tickedIds = useRef<readonly string[]>([]);
  useLayoutEffect(() => {
    tickedIds.current = selectedRoles.map((r) => r.id);
  });

  const expiryIsDate = isEmptyOrDate(roleExpiry, expiryField.unfinished);
  const assignHint = assignHintFor({
    expiryIsDate,
    hasNoEmployment,
    heldRoles: heldRolesState(assignmentsQuery),
    roleDepartment,
    roleScope,
    roleCount: selectedRoles.length,
  });

  async function refresh() {
    // The table uses the base key. The dialog adds the user filter to it.
    await invalidateKeys(queryClient, [authGetRoleAssignmentsQueryKey({})]);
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

  /** The person's roles as they are now, or null when they cannot be read. */
  async function readAssignments(): Promise<Assignments | null> {
    try {
      // Not through the query library: when the last screen with this list goes away
      // during the read, it gives its older list back without an error.
      const { data } = await authGetRoleAssignments({
        query: { user_id: user.id },
        throwOnError: true,
      }).unwrap();
      return data;
    } catch (error) {
      if (twoStepProblem(error)) throw error;
      const refusal = refusalOf(error);
      if (refusal) {
        // The page ends, and this session at once: no role after this one is looked at.
        sessionRef.current = { key: null };
        onRefusal?.(refusal);
      } else {
        reportError(error, "hr-role-assign-check");
      }
      return null;
    }
  }

  /**
   * Why a role must not go out now, or null. What goes out is what is ticked in the open
   * dialog, up to the last moment. And the API takes a second assignment of the same
   * role, where revoking one of the two would leave the access in place: somebody else can
   * have given it since the list was drawn, while a code was asked for, or while the role
   * before it was sent.
   */
  async function whyNot(
    role: RolePublic,
    session: typeof sessionRef.current
  ): Promise<{ done: boolean; why: string } | null> {
    // Not `done`: nothing was sent, so there is nothing to read again either.
    const closed = {
      done: false,
      why: "Manage was closed before it was sent.",
    };
    if (session !== sessionRef.current) return closed;
    const now = await readAssignments();
    if (session !== sessionRef.current) return closed;
    if (!now) {
      return {
        done: false,
        why: "the roles this person has could not be checked. Try again.",
      };
    }
    if (heldRoleIdsOf(now).has(role.id)) {
      return { done: true, why: "this person has it already." };
    }
    return tickedIds.current.includes(role.id)
      ? null
      : {
          done: true,
          why: "it is no longer ticked, or no longer on the list of roles.",
        };
  }

  /** Looks again, sends one role and returns its outcome. */
  async function assignOne(
    { body, role }: RoleRequest,
    session: typeof sessionRef.current
  ): Promise<RoleOutcome> {
    const stop = await whyNot(role, session);
    if (stop) {
      return {
        roleId: role.id,
        roleName: role.name,
        assigned: false,
        done: stop.done,
        message: `${role.name} was not assigned: ${stop.why}`,
      };
    }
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
        unknown: failure.unexpected,
      };
    }
  }

  /** Stops when the whole batch needs a fresh code or a two-step sign-in. */
  async function assignBatch(
    requests: RoleRequest[],
    session: typeof sessionRef.current
  ) {
    const outcomes: RoleOutcome[] = [];
    for (const [index, request] of requests.entries()) {
      try {
        outcomes.push(await assignOne(request, session));
      } catch (error) {
        if (twoStepProblem(error)) {
          for (const { role } of requests.slice(index)) {
            outcomes.push({
              roleId: role.id,
              roleName: role.name,
              assigned: false,
              message: `${role.name} was not assigned: ${hrApiErrorMessage(error)}`,
            });
          }
          break;
        }
        if (!isStepUpRequired(error)) throw error;
        return { outcomes, waiting: requests.slice(index) };
      }
    }
    return { outcomes, waiting: [] };
  }

  /**
   * Shows what happened to a batch, or says it in toasts when the dialog was closed
   * meanwhile. `settled` leaves the selection.
   */
  function showOutcomes(
    session: typeof sessionRef.current,
    all: RoleOutcome[],
    settled: RoleOutcome[],
    waiting: boolean
  ) {
    const given = givenLine(all, user.username);
    if (session !== sessionRef.current) {
      const problems = all.flatMap((o) => (o.assigned ? [] : [o.message]));
      if (given) toast.success(given);
      if (problems.length > 0) {
        toast.error(`${user.username}: ${problems.join(" ")}`);
      }
      return;
    }
    const gone = new Set(settled.map((outcome) => outcome.roleId));
    setSelectedRoleIds((current) => current.filter((id) => !gone.has(id)));
    if (given && !waiting && all.every((outcome) => outcome.assigned)) {
      // Full success: one toast, no inline copy.
      setRoleResults(null);
      toast.success(given);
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
    const { outcomes, waiting } = await assignBatch(requests, session);
    const all = [...earlier, ...outcomes];
    const settled = outcomes.filter((o) => o.assigned || o.done);
    showOutcomes(session, all, settled, waiting.length > 0);
    if (waiting.length > 0) {
      const what = waiting.map(({ role }) => role.name).join(", ");
      refused(session, () => sendRoles(waiting, all, true), {
        afterStepUp,
        given: givenLine(all, user.username),
        what,
      });
    }
    // Also when a role was left out, or its answer is missing: the list on the screen
    // is older than that.
    if (settled.length > 0 || outcomes.some(isUnknown)) {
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
        refused(session, () => revoke(assignmentId, roleName, true), {
          afterStepUp,
          what: `revoke ${roleName}`,
        });
        return;
      }
      reportError(error, "hr-role-revoke");
      toast.error(
        isRefusal(error)
          ? `Could not revoke ${roleName} from ${user.username}. Try again.`
          : notKnownMessage(
              `${roleName} was revoked from ${user.username}`,
              "the person's roles"
            )
      );
      // The list on the screen can be older than what is stored, also after a refusal.
      await refresh();
      return;
    }
    await refresh();
    toast.success(`Revoked ${roleName} from ${user.username}`);
  }

  async function toggleActive(afterStepUp = false) {
    const session = sessionRef.current;
    const done = user.is_active ? "deactivated" : "reactivated";
    const remember = rememberUser(queryClient);
    try {
      const changed = await updateUserMutation.mutateAsync({
        path: { user_id: user.id },
        body: {
          is_active: !user.is_active,
          // Refused when somebody else has restored it meanwhile (#5140).
          ...restoredClosing(user),
        },
      });
      remember(changed, "is_active");
    } catch (error) {
      if (isStepUpRequired(error)) {
        // A second refusal after a good code is the console-only case (#3453).
        refused(session, () => toggleActive(true), {
          afterStepUp,
          again: REACTIVATE_STEP_UP_MESSAGE,
        });
        return;
      }
      reportError(error, "hr-account-toggle");
      toast.error(
        isRefusal(error)
          ? `Could not change the account of ${user.username}. Try again.`
          : notKnownMessage(`${user.username} was ${done}`, "the account")
      );
      await invalidateAfterAccountChange(queryClient, user.id);
      return;
    }
    await invalidateAfterAccountChange(queryClient, user.id);
    toast.success(`${user.username} ${done}`);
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
        <div className="flex flex-col gap-4 empty:hidden">{notices}</div>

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
          <div className="flex min-w-0 flex-col gap-6">
            <CmsAccessControl key={user.id} open={open} user={user} />
            <SignalCmsAccess
              key={`signal-${user.id}`}
              open={open}
              user={user}
            />
          </div>
          <div className="min-w-0">
            <EmploymentSection
              currentEmployment={employmentQuery.data}
              departments={departments}
              isFetching={
                employmentQuery.isFetching || departmentsQuery.isFetching
              }
              key={user.id}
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
            {couldNotRead(assignmentsQuery) ? (
              <RetryNotice
                busy={assignmentsQuery.isFetching}
                message="The roles this person has could not be loaded."
                onRetry={() => {
                  assignmentsQuery.refetch({ cancelRefetch: false });
                }}
              />
            ) : null}
            {assignments.length === 0 && assignmentsQuery.isSuccess ? (
              <span className="text-muted-foreground text-sm">
                No roles assigned.
              </span>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {assignments.map((assignment) => {
                // With the id, so that nobody revokes one unknown role for another.
                const name =
                  rolesById.get(assignment.role_id)?.name ??
                  `Unknown role ${assignment.role_id}`;
                return (
                  <Badge
                    className="h-auto max-w-full min-w-0 text-left break-words whitespace-normal"
                    key={assignment.id}
                    variant="secondary"
                  >
                    {name} · {assignment.scope}
                    {assignment.is_effective === false ? " · inactive" : ""}
                    {assignment.authority_assignment_id ? " · delegated" : ""}
                    {assignment.department_id
                      ? ` / ${assignment.department_id}`
                      : ""}
                    {assignment.effective_to
                      ? ` · ends ${assignment.effective_to}`
                      : ""}
                    <button
                      aria-label={`Revoke ${name}`}
                      className="hover:text-destructive ml-1 rounded-sm"
                      disabled={locked || assignmentsQuery.isFetching}
                      onClick={() => start(() => revoke(assignment.id, name))}
                      type="button"
                    >
                      <X className="size-3" />
                    </button>
                  </Badge>
                );
              })}
            </div>
            <InactiveRoleNote assignments={assignments} />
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
                key={user.id}
                max="9999-12-31T23:59"
                onBlur={expiryField.check}
                onChange={(event) => {
                  setRoleExpiry(event.target.value);
                  expiryField.check();
                }}
                onKeyUp={expiryField.check}
                ref={expiryField.ref}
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
              <RoleListState
                empty={assignableRoles.length === 0}
                incomplete={rolesIncomplete}
              />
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
                  if (!expiryField.check()) return;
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

          <div className="flex flex-col gap-4 md:col-span-2">
            <Separator />
            {isSuperuser && <ClosedAccountNotice user={user} />}
            {isDeletedForGood(user) ? (
              <p className="text-muted-foreground text-sm">
                This account was deleted for good and cannot be opened again.
              </p>
            ) : null}
            {isSuperuser && !isDeletedForGood(user) && (
              <DialogFooter>
                <Button
                  disabled={locked}
                  onClick={() => start(() => toggleActive())}
                  type="button"
                  variant={user.is_active ? "destructive" : "default"}
                >
                  <ShieldMinus data-icon="inline-start" />
                  {accountActionLabel(user)}
                </Button>
              </DialogFooter>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
