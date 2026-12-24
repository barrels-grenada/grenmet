import type { KeyPublic } from "@barrelsgd/api-client";
import {
  Archive,
  CircleHelp,
  KeyRound,
  TriangleAlert,
  UserRound,
} from "lucide-react";
import { KEY_WORDS } from "@/lib/fleet/words";
import { when } from "@/lib/report-format";

const ICONS = {
  in: KeyRound,
  lost: CircleHelp,
  out: UserRound,
  retired: Archive,
};

/** Who has a key, in words: a colleague, or a person of another company. */
export function holderOf(
  key: Pick<
    KeyPublic,
    "holder_company" | "holder_member_name" | "holder_name" | "holder_user_id"
  >
): string | null {
  if (key.holder_user_id) {
    return key.holder_member_name ?? "a colleague without a name";
  }
  return key.holder_name ? `${key.holder_name}, ${key.holder_company}` : null;
}

/** Where a key is now, in words with an icon. */
export function KeyState({ item }: Readonly<{ item: KeyPublic }>) {
  const Icon = ICONS[item.status];
  const holder = item.status === "out" ? holderOf(item) : null;
  return (
    <div className="space-y-1">
      <p className="inline-flex items-center gap-1.5 font-semibold break-words">
        <Icon aria-hidden="true" className="size-5 shrink-0" />
        {holder ? `With ${holder}` : KEY_WORDS[item.status]}
      </p>
      {item.out_since && item.status === "out" ? (
        <p className="text-muted-foreground">Since {when(item.out_since)}</p>
      ) : null}
      {item.due_back_at ? (
        <p className="flex items-center gap-1.5">
          {item.overdue ? (
            <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          ) : null}
          {item.overdue ? "Late, was due back" : "Due back"}{" "}
          {when(item.due_back_at)}
        </p>
      ) : null}
      {item.left ? (
        <p className="flex items-center gap-1.5">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />
          The holder is no longer in this organisation
        </p>
      ) : null}
      {item.with_tenant ? <p>A tenant has this key</p> : null}
      {item.offered_to && !item.offered_to_me ? (
        <p>
          Offered to {item.offered_to_name ?? "a colleague without a name"}, not
          answered yet
        </p>
      ) : null}
    </div>
  );
}
