"use client";

import type { TafIssueTime } from "@barrelsgd/api-client";
import {
  aviationmetGetSettingsQueryKey,
  useAviationmetGetSettings,
  useAviationmetUpdateSettings,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Label } from "@barrelsgd/ui/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { organisationKey } from "@/lib/organisation-key";
import { useAccountClient } from "@/lib/page-account-client";

const CHOICES: Record<TafIssueTime, { choice: string; sentence: string }> = {
  undecided: {
    choice: "Two hours to one hour before",
    sentence:
      "Routine TAFs go out from two hours to one hour before their validity.",
  },
  two_hours: {
    choice: "Two hours before the validity",
    sentence: "Routine TAFs go out two hours before their validity.",
  },
  one_hour: {
    choice: "One hour before the validity",
    sentence: "Routine TAFs go out one hour before their validity.",
  },
};
const ORDER = ["undecided", "two_hours", "one_hour"] as const;

/** When routine TAFs go out; who may change the settings chooses it here. */
export function TafIssueTimeSetting({
  canManage,
  onChanged,
  organisationId,
}: {
  canManage: boolean;
  onChanged: () => void;
  organisationId: string;
}) {
  const id = useId();
  const headers = { "X-Barrels-Organisation": organisationId };
  const client = useQueryClient();
  const queryKey = organisationKey(
    aviationmetGetSettingsQueryKey(),
    organisationId
  );
  const settings = useAviationmetGetSettings(
    { headers },
    {
      query: {
        queryKey,
        retry: false,
      },
    }
  );
  const update = useAviationmetUpdateSettings({
    client: { client: useAccountClient() },
  });
  const [chosen, setChosen] = useState<TafIssueTime | null>(null);
  const current = settings.data?.taf_issue_time;
  if (!current) return null;
  const shown = chosen ?? current;

  return (
    <div className="space-y-2">
      <p className="text-muted-foreground text-sm">
        {CHOICES[current].sentence}
      </p>
      {canManage ? (
        <form
          className="flex flex-wrap items-center gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            update.mutate(
              { body: { taf_issue_time: shown }, headers },
              {
                onSuccess: (saved) => {
                  client.setQueryData(queryKey, saved);
                  setChosen(null);
                  onChanged();
                },
              }
            );
          }}
        >
          <Label htmlFor={id}>Routine TAFs go out</Label>
          <NativeSelect
            className="[&_select]:h-11"
            disabled={update.isPending}
            id={id}
            onChange={(event) =>
              setChosen(ORDER.find((key) => key === event.target.value) ?? null)
            }
            value={shown}
          >
            {ORDER.map((key) => (
              <NativeSelectOption key={key} value={key}>
                {CHOICES[key].choice}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {shown === current ? null : (
            <Button className="h-11" disabled={update.isPending} type="submit">
              Save
            </Button>
          )}
          {update.isError ? (
            <p className="text-destructive text-sm" role="alert">
              The issue time was not saved. Try again.
            </p>
          ) : null}
        </form>
      ) : null}
    </div>
  );
}
