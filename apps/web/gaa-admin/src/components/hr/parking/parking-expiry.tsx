"use client";

import { hrGetParkingPermits } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  ExpiryBadge,
  ExpiryFilter,
  expiryState,
  grenadaToday,
} from "@/components/hr/expiry";
import { Pager } from "@/components/hr/pager";

export function ParkingExpiry() {
  const [page, setPage] = useState(1);
  const [filter, setFilter] = useState("all");
  const query = useQuery({
    queryKey: ["parking-expiry", page],
    queryFn: () =>
      hrGetParkingPermits({
        query: { page, size: 20 },
      }).unwrap(),
  });
  // Without an application the list above says so, and there is no date to show. Only a
  // read that went well and was empty hides it: a failed read keeps the last answer.
  if (query.isSuccess && query.data.count === 0) return null;
  const today = grenadaToday();
  const rows =
    query.data?.data.filter(
      (permit) =>
        filter === "all" ||
        expiryState(permit.vehicle_insurance_expiry_date, today) === filter ||
        (permit.issued_at && expiryState(permit.valid_to, today) === filter)
    ) ?? [];
  return (
    <section aria-label="Parking expiry" className="space-y-4">
      <h2 className="text-xl font-medium">Expiry dates</h2>
      <p className="text-muted-foreground">
        Your parking applications, permit validity and vehicle insurance dates.
        Expiry dates alone do not confirm approval or access.
      </p>
      <ExpiryFilter onChange={setFilter} value={filter} />
      {query.isPending && <p role="status">Loading parking permits…</p>}
      {query.isError && (
        <div role="alert">
          <p>Unable to load parking permits.</p>
          <Button onClick={() => query.refetch()} variant="outline">
            Retry
          </Button>
        </div>
      )}
      {query.isSuccess && (
        <>
          {!rows.length && <p>No parking permits match on this page.</p>}
          <ul className="space-y-3">
            {rows.map((permit) => (
              <li
                className="border-border space-y-2 rounded-lg border p-4"
                key={permit.id}
              >
                <h3 className="font-medium">
                  {permit.vehicle_registration_no}
                </h3>
                <p className="text-sm">Application: {permit.status}</p>
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  Vehicle insurance:{" "}
                  {permit.vehicle_insurance_expiry_date ?? "Not recorded"}{" "}
                  <ExpiryBadge
                    date={permit.vehicle_insurance_expiry_date}
                    today={today}
                  />
                </p>
                {permit.issued_at ? (
                  <p className="flex flex-wrap items-center gap-2 text-sm">
                    Decal {permit.decal_number ?? ""}:{" "}
                    {permit.valid_to ?? "Expiry not recorded"}{" "}
                    <ExpiryBadge date={permit.valid_to} today={today} />
                  </p>
                ) : (
                  <p className="text-sm">Decal not issued</p>
                )}
              </li>
            ))}
          </ul>
          <Pager
            count={query.data.count}
            onPage={setPage}
            page={page}
            what="application"
          />
        </>
      )}
    </section>
  );
}
