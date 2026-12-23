import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { TafPublic } from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import { amendRule, cancelRule, placesOf, sectionOf } from "./taf";

type Row = [
  id: string,
  type: TafPublic["message_type"],
  status: TafPublic["status"],
  from: string,
  to: string,
  issued: string | null,
  replaces: string | null,
];
interface Case {
  amend: string[];
  in_force: string | null;
  name: string;
  now: string;
  tafs: Row[];
}

/** The API's tests read the same table, so the desk and the API cannot part. */
function cases(): Case[] {
  let dir = import.meta.dirname;
  while (!existsSync(path.join(dir, "apps/api/fastapi"))) {
    const parent = path.dirname(dir);
    if (parent === dir) throw new Error("monorepo root not found");
    dir = parent;
  }
  const table = path.join(
    dir,
    "apps/api/fastapi/tests/fixtures/taf_in_force.json"
  );
  return JSON.parse(readFileSync(table, "utf8")).cases;
}

function tafOf([id, type, status, from, to, issued, replaces]: Row): TafPublic {
  return {
    aerodrome: "TGPY",
    checked_at: null,
    checked_by: null,
    created_at: issued ?? from,
    delta: null,
    drafted_by: "alice",
    findings: [],
    forecast: null,
    id,
    issued_at: issued,
    issued_by: null,
    lead_time_minutes: null,
    message_type: type,
    reason: null,
    report_check: null,
    revision: 1,
    status,
    supersedes_id: replaces,
    text: "TAF TGPY",
    valid_from: from,
    valid_to: to,
  };
}

describe("the TAF in force", () => {
  it.each(cases())("$name", (one) => {
    const now = new Date(one.now);
    const rows = one.tafs.map(tafOf);
    // The order in which the lists give them says nothing.
    for (const tafs of [rows, rows.toReversed()]) {
      const places = placesOf(tafs, now);
      const ids = (rule: (taf: TafPublic) => boolean) =>
        tafs
          .filter(rule)
          .map((taf) => taf.id)
          .sort();
      expect(ids((taf) => sectionOf(taf, now, places) === "issued")).toEqual(
        one.in_force ? [one.in_force] : []
      );
      expect(ids((taf) => amendRule(taf, places, tafs))).toEqual(one.amend);
      expect(ids((taf) => cancelRule(taf, places))).toEqual(
        one.amend.filter((id) =>
          tafs.some((taf) => taf.id === id && taf.status === "issued")
        )
      );
    }
  });
});
