"use client";

import {
  aviationmetGetSettingsQueryKey,
  useAviationmetGetSettings,
} from "@barrelsgd/api-client";

/**
 * The organisation's second-person setting (#4115). While it loads or if it
 * cannot be read the desk assumes the rule is on, the stricter view; the API
 * decides either way.
 */
export function useSecondPerson(organisationId: string): boolean {
  const query = useAviationmetGetSettings(
    { headers: { "X-Barrels-Organisation": organisationId } },
    {
      query: {
        // The organisation is a header the generated key omits; key on it.
        queryKey: [
          ...aviationmetGetSettingsQueryKey(),
          { organisationId },
        ] as unknown as ReturnType<typeof aviationmetGetSettingsQueryKey>,
        retry: false,
      },
    }
  );
  return query.data?.require_second_person ?? true;
}
