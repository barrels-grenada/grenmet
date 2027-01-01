"use client";
import type { RoleConfiguration } from "@barrelsgd/api-client";
import {
  authGetPermissions,
  hrGetRoleConfiguration,
  hrUpdateRoleConfiguration,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo, useRef, useState } from "react";
import { useKeepFocus } from "@/hooks/use-keep-focus";
import { readAllPages } from "@/lib/read-pages";
import { isStepUpRequired } from "../users/superuser-action-error";
import { useStepUpRetry } from "../users/use-step-up-retry";
import type { CatalogPermission } from "./group-permissions";
import { groupPermissions } from "./group-permissions";

function PermissionEditor({
  role,
  catalog,
}: {
  role: RoleConfiguration;
  catalog: CatalogPermission[];
}) {
  const client = useQueryClient();
  const groups = useMemo(() => groupPermissions(catalog), [catalog]);
  const [keys, setKeys] = useState(role.permission_keys);
  const saving = useRef<HTMLDivElement>(null);
  const stepUp = useStepUpRetry(saving);
  const retried = useRef(false);
  const save = useMutation({
    mutationFn: () =>
      hrUpdateRoleConfiguration({
        path: { role_id: role.id },
        body: { permission_keys: keys },
      }).unwrap(),
    onError: (error) => {
      // One retry after a good code; a second refusal is shown as a failure.
      const wasRetry = retried.current;
      retried.current = false;
      if (!isStepUpRequired(error) || wasRetry) return;
      stepUp.ask(
        () => {
          retried.current = true;
          save.mutate();
        },
        // A cancelled change is not a failed one.
        { onCancel: () => save.reset() }
      );
    },
    onSuccess: () => {
      retried.current = false;
      return client.invalidateQueries({ queryKey: ["permission-bundles"] });
    },
  });
  const rememberFocus = useKeepFocus(save.isPending || stepUp.waiting, saving);
  return (
    <details className="rounded-lg border p-4">
      <summary className="cursor-pointer font-medium">
        {role.name} · {role.permission_keys.length} permissions
      </summary>
      <p className="py-2 text-sm">
        Changes affect everyone holding this role. Department scope is set on
        each assignment.
      </p>
      <div className="space-y-2 py-3">
        {groups.map((group) => {
          const held = group.permissions.filter((permission) =>
            keys.includes(permission.key)
          ).length;
          return (
            <details
              className="rounded-md border p-3"
              data-testid={`permission-group-${group.domain}`}
              key={group.domain}
            >
              <summary className="cursor-pointer text-sm font-medium">
                {group.label} · {held} of {group.permissions.length}
              </summary>
              <div className="grid gap-2 pt-2 md:grid-cols-2">
                {group.permissions.map((permission) => (
                  <label
                    className="flex items-start gap-2 text-sm"
                    key={permission.key}
                  >
                    <input
                      checked={keys.includes(permission.key)}
                      onChange={(event) =>
                        setKeys((current) =>
                          event.target.checked
                            ? [...current, permission.key]
                            : current.filter(
                                (value) => value !== permission.key
                              )
                        )
                      }
                      type="checkbox"
                    />
                    <span>
                      {permission.key}
                      <span className="text-muted-foreground block">
                        {permission.description}
                      </span>
                    </span>
                  </label>
                ))}
              </div>
            </details>
          );
        })}
      </div>
      <div ref={saving} tabIndex={-1}>
        <Button
          disabled={save.isPending}
          onClick={() => {
            rememberFocus();
            // A prompt left by an earlier refusal must not send this save again.
            stepUp.cancel();
            save.mutate();
          }}
        >
          Save {role.name} permissions
        </Button>
        {save.isSuccess && <p role="status">Permissions saved.</p>}
        {save.isError && !stepUp.waiting && (
          <p role="alert">Unable to save permissions.</p>
        )}
        {stepUp.prompt}
      </div>
    </details>
  );
}
export function PermissionSetsPanel() {
  const roles = useQuery({
    queryKey: ["permission-bundles"],
    queryFn: () => hrGetRoleConfiguration({}).unwrap(),
  });
  const permissions = useQuery({
    queryKey: ["permission-catalogue"],
    // readAllPages tries each page twice itself, and never a refusal.
    retry: false,
    queryFn: () =>
      readAllPages((page, size) =>
        authGetPermissions({ query: { page, size } }).unwrap()
      ),
  });
  if (roles.isPending || permissions.isPending)
    return <p>Loading permissions…</p>;
  if (roles.isError || permissions.isError)
    return (
      <p role="alert">
        Unable to load permissions. Administrator access is required.
      </p>
    );
  return (
    <section className="space-y-3">
      <h2 className="text-xl font-semibold">Permission sets</h2>
      <p>
        Grant only the capabilities needed for a task. Job titles do not grant
        these permissions.
      </p>
      {roles.data.map((role) => (
        <PermissionEditor
          catalog={permissions.data}
          key={role.id}
          role={role}
        />
      ))}
    </section>
  );
}
