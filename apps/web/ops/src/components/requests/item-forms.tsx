import type { FoundItemPublic } from "@barrelsgd/api-client";
import { KeptForm } from "@/components/kept-form";
import { BUTTON, FIELD, LINK } from "@/components/report-frame";

const PRESSED =
  "hover:bg-muted inline-flex min-h-12 cursor-pointer items-center rounded-md border px-4";

interface FormProps {
  api: string;
  item: FoundItemPublic;
}

function EditForm({ api, item }: FormProps) {
  const fields = [
    { label: "Description", max: 500, name: "description" },
    { label: "Where it was found", max: 200, name: "place_found" },
    { label: "Where it is kept", max: 120, name: "storage_place" },
  ] as const;
  return (
    <details>
      <summary className={PRESSED}>Correct it or move it</summary>
      <KeptForm action={api} className="mt-3 max-w-2xl space-y-4" comesBack>
        <input name="change" type="hidden" value="edit" />
        {fields.map(({ label, max, name }) => (
          <label className="block" key={name}>
            {label}
            <input
              name={`was_${name}`}
              type="hidden"
              value={item[name] ?? ""}
            />
            <textarea
              className={FIELD}
              defaultValue={item[name] ?? ""}
              maxLength={max}
              name={name}
              required
              rows={name === "description" ? 3 : 1}
            />
          </label>
        ))}
        <button className={BUTTON} type="submit">
          Save
        </button>
      </KeptForm>
    </details>
  );
}

function MatchForm({ api, request }: { api: string; request?: string }) {
  if (!request) {
    return (
      <p className="text-muted-foreground">
        To match it, open the lost property request and look for found items
        from there.
      </p>
    );
  }
  return (
    <KeptForm action={api}>
      <input name="request_id" type="hidden" value={request} />
      <button className={BUTTON} name="change" type="submit" value="match">
        This is the item of the request
      </button>
    </KeptForm>
  );
}

/** Sent back, so an item matched to another request meanwhile stays as it is. */
function ShownMatch({ item }: { item: FoundItemPublic }) {
  return (
    <input
      name="matched_request_id"
      type="hidden"
      value={item.request_id ?? ""}
    />
  );
}

function HandOverForm({ api, item }: FormProps) {
  return (
    <details>
      <summary className={PRESSED}>Hand it over</summary>
      <KeptForm action={api} className="mt-3 max-w-2xl space-y-4" comesBack>
        <input name="change" type="hidden" value="hand_over" />
        <ShownMatch item={item} />
        <label className="block">
          Who collected it
          <input
            // The browser would offer the names of earlier collectors.
            autoComplete="off"
            className={FIELD}
            maxLength={120}
            name="handed_over_to"
            required
          />
        </label>
        <label className="flex min-h-12 items-center gap-3">
          <input
            className="size-5 shrink-0"
            data-no-draft=""
            name="identity_checked"
            required
            type="checkbox"
            value="1"
          />
          I looked at their photo ID. Do not write its number anywhere.
        </label>
        <p>This cannot be undone.</p>
        <button className={BUTTON} type="submit">
          Record the hand-over
        </button>
      </KeptForm>
    </details>
  );
}

function DisposeForm({ api }: { api: string }) {
  return (
    <details>
      <summary className={PRESSED}>Dispose of it</summary>
      <KeptForm action={api} className="mt-3 max-w-2xl space-y-4" comesBack>
        <input name="change" type="hidden" value="dispose" />
        <label className="block">
          What was done with it
          <textarea
            className={FIELD}
            maxLength={500}
            name="note"
            required
            rows={3}
          />
        </label>
        <p>This cannot be undone.</p>
        <button className={BUTTON} type="submit">
          Record it
        </button>
      </KeptForm>
    </details>
  );
}

/** What this person may do with the item now. FastAPI says which steps those are. */
export function ItemForms({
  api,
  item,
  request,
}: FormProps & { request?: string }) {
  const can = new Set(item.steps);
  if (can.size === 0) return null;
  // Matched to another request after the search: its sender is not at the desk.
  const elsewhere = Boolean(
    request && item.request_id && item.request_id !== request
  );
  return (
    <section aria-labelledby="do" className="space-y-3 border-t pt-4">
      <h2 className="text-lg font-semibold" id="do">
        What to do now
      </h2>
      {can.has("match") ? <MatchForm api={api} request={request} /> : null}
      {can.has("hand_over") && !elsewhere ? (
        <HandOverForm api={api} item={item} />
      ) : null}
      {elsewhere ? (
        <p role="status">
          This item now belongs to another request than the one you came from.
          To hand it over, open the request it belongs to first.
        </p>
      ) : null}
      {can.has("unmatch") ? (
        <KeptForm action={api}>
          <ShownMatch item={item} />
          <button className={LINK} name="change" type="submit" value="unmatch">
            It is not the item of that request
          </button>
        </KeptForm>
      ) : null}
      {can.has("edit") ? <EditForm api={api} item={item} /> : null}
      {can.has("dispose") ? <DisposeForm api={api} /> : null}
    </section>
  );
}
