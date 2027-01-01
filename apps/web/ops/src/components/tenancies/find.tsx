import { FIELD, LINK } from "@/components/controls";

/** A search over the list of the page. */
export function Find({
  action,
  label,
  q,
}: Readonly<{ action: string; label: string; q: string }>) {
  return (
    <form
      action={action}
      autoComplete="off"
      className="flex max-w-xl flex-wrap items-end gap-3"
    >
      <label className="block">
        {label}
        <input
          className={FIELD}
          defaultValue={q}
          maxLength={120}
          name="q"
          type="search"
        />
      </label>
      <button className={LINK} type="submit">
        Find
      </button>
    </form>
  );
}
