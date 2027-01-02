import type {
  AdminRolePublic,
  UserRoleAssignmentPublic,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@barrelsgd/ui/components/ui/table";
import Link from "next/link";
import {
  revokeAssignmentAction,
  setPersonRoleAction,
} from "@/app/(console)/people/actions";

// Server-rendered forms: each button posts to a server action that re-checks everything
// in FastAPI and comes back with a fixed notice code. No client state is needed.
//
// The API's `role_names` merges plain links with live organisation assignments, so a
// role held only through an organisation looks the same there. The page therefore shows
// organisation-held roles from the assignment list, and only offers a plain-link revoke
// for roles that no live assignment explains.

/** Written state, never colour alone. `undefined` when the list could not be matched. */
function stateLabel(held: boolean | undefined): string {
  if (held === undefined) return "Unknown";
  return held ? "Held (plain link)" : "Not held";
}

/**
 * Every console role. A plain link is granted or revoked. A role that a live organisation
 * assignment holds is not changed here: it is revoked from its assignment row.
 */
export function PersonRoles({
  assignedRoleIds,
  heldNames,
  roles,
  userId,
}: {
  assignedRoleIds: ReadonlySet<string>;
  heldNames: ReadonlySet<string> | undefined;
  roles: readonly AdminRolePublic[];
  userId: string;
}) {
  if (roles.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        No roles exist yet. Create one on the Roles page first.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Role</TableHead>
            <TableHead>State</TableHead>
            <TableHead className="text-right">Change</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {roles.map((role) => (
            <PersonRoleRow
              assigned={assignedRoleIds.has(role.id)}
              held={heldNames ? heldNames.has(role.name) : undefined}
              key={role.id}
              role={role}
              userId={userId}
            />
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function PersonRoleRow({
  assigned,
  held,
  role,
  userId,
}: {
  assigned: boolean;
  held: boolean | undefined;
  role: AdminRolePublic;
  userId: string;
}) {
  let state = stateLabel(held);
  let change: React.ReactNode = null;
  if (assigned) {
    state = "Through an organisation";
    change = (
      <span className="text-muted-foreground text-xs">
        Revoke it in Organisation roles
      </span>
    );
  } else if (held !== undefined && (held || role.name !== "hr-admin")) {
    change = (
      <form action={setPersonRoleAction} className="inline">
        <input name="user_id" type="hidden" value={userId} />
        <input name="role_id" type="hidden" value={role.id} />
        <Button
          name="intent"
          type="submit"
          value={held ? "revoke" : "grant"}
          variant={held ? "outline" : "default"}
        >
          {held ? `Revoke plain link to ${role.name}` : `Grant ${role.name}`}
        </Button>
      </form>
    );
  }
  return (
    <TableRow>
      <TableCell className="font-medium">
        <Link className="underline" href={`/roles/${role.id}`}>
          {role.name}
        </Link>
      </TableCell>
      <TableCell>{state}</TableCell>
      <TableCell className="text-right">{change}</TableCell>
    </TableRow>
  );
}

/** Organisation role assignments of this person, with revoke for live ones. */
export function PersonAssignments({
  assignments,
  organisationNames,
  roleNames,
  userId,
}: {
  assignments: readonly UserRoleAssignmentPublic[];
  organisationNames: ReadonlyMap<string, string>;
  roleNames: ReadonlyMap<string, string>;
  userId: string;
}) {
  if (assignments.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        No organisation roles. Plain console roles are listed above.
      </p>
    );
  }
  return (
    <div className="overflow-x-auto rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Role</TableHead>
            <TableHead>Organisation</TableHead>
            <TableHead>State</TableHead>
            <TableHead className="text-right">Change</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {assignments.map((assignment) => (
            <TableRow key={assignment.id}>
              <TableCell className="font-medium">
                {roleNames.get(assignment.role_id) ?? "Unknown role"}
              </TableCell>
              <TableCell>
                {organisationNames.get(assignment.organisation_id) ??
                  assignment.organisation_id}
              </TableCell>
              <TableCell>
                {assignment.is_effective ? (
                  "Active"
                ) : (
                  <Badge variant="outline">Ended</Badge>
                )}
              </TableCell>
              <TableCell className="text-right">
                {assignment.is_effective ? (
                  <form action={revokeAssignmentAction} className="inline">
                    <input name="user_id" type="hidden" value={userId} />
                    <input
                      name="assignment_id"
                      type="hidden"
                      value={assignment.id}
                    />
                    <input
                      name="role_id"
                      type="hidden"
                      value={assignment.role_id}
                    />
                    <Button type="submit" variant="outline">
                      Revoke
                    </Button>
                  </form>
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
