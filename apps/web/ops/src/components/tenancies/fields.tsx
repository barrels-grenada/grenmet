import { FIELD } from "@/components/controls";
import { SHOWN_FIELD } from "@/lib/fleet/inputs";

/** One text field. With `shown` it also sends what the page showed. */
export function Text({
  hint,
  label,
  most,
  name,
  noDraft = false,
  draftStart = false,
  options,
  optional = false,
  required = !optional,
  shown = false,
  type = "text",
  value = "",
}: Readonly<{
  hint?: string;
  label: string;
  most?: number;
  name: string;
  noDraft?: boolean;
  draftStart?: boolean;
  /** Known values to pick from; another one can still be typed. */
  options?: string[];
  optional?: boolean;
  /** Off for a field that may stay empty only together with others. */
  required?: boolean;
  shown?: boolean;
  type?: "date" | "email" | "number" | "tel" | "text";
  value?: string;
}>) {
  const list = options?.length ? `${name}-known` : undefined;
  return (
    <div>
      <label className="block">
        {label}
        {optional ? " (optional)" : ""}
        <input
          autoComplete="off"
          className={FIELD}
          data-draft-start={draftStart ? "" : undefined}
          data-no-draft={noDraft ? "" : undefined}
          defaultValue={value}
          list={list}
          maxLength={most}
          min={type === "number" ? 0 : undefined}
          name={name}
          required={required}
          type={type}
        />
        {hint ? <span className="text-muted-foreground">{hint}</span> : null}
      </label>
      {list ? (
        <datalist id={list}>
          {[...new Set(options)].map((option) => (
            <option key={option} value={option} />
          ))}
        </datalist>
      ) : null}
      {shown ? (
        <input name={`${SHOWN_FIELD}${name}`} type="hidden" value={value} />
      ) : null}
    </div>
  );
}

/** One choice from a fixed list, empty until somebody chooses. */
export function Choice({
  hint,
  label,
  name,
  options,
  shown = false,
  value = "",
}: Readonly<{
  hint?: string;
  label: string;
  name: string;
  options: [value: string, words: string][];
  shown?: boolean;
  value?: string;
}>) {
  return (
    <label className="block">
      {label}
      <select className={FIELD} defaultValue={value} name={name} required>
        <option value="">Choose…</option>
        {options.map(([option, words]) => (
          <option key={option} value={option}>
            {words}
          </option>
        ))}
      </select>
      {hint ? <span className="text-muted-foreground">{hint}</span> : null}
      {shown ? (
        <input name={`${SHOWN_FIELD}${name}`} type="hidden" value={value} />
      ) : null}
    </label>
  );
}

/** A tick on a record that exists. */
export function Tick({
  label,
  name,
  on,
}: Readonly<{ label: string; name: string; on: boolean }>) {
  return (
    <label className="flex min-h-12 items-center gap-3">
      <input
        className="size-5"
        defaultChecked={on}
        name={name}
        type="checkbox"
      />
      {label}
      <input
        name={`${SHOWN_FIELD}${name}`}
        type="hidden"
        value={on ? "on" : ""}
      />
    </label>
  );
}
