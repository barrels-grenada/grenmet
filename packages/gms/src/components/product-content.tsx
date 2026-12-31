import type { ProductContent, ProductField } from "../products";
import {
  isRainChanceNotGiven,
  LEGACY_CLIMATE_FIELDS,
  presentationFields,
  productTitle,
} from "../products";

const DATE_SEPARATOR = /^(\d{4}-\d{2}-\d{2})T/u;
const RANGE_FROM = /^(.*), from$/u;
// Editor hints ("(leave ...)", "(optional ...)") are not for the public page;
// other parentheses are units and stay.
const EDITOR_HINT = /\s*\((?:leave|optional)[^)]*\)/giu;
const UP_TO_HINT = /'up to'/u;
const ZERO = /^0(\.0+)?$/u;
export interface ProductRow {
  key: string;
  label: string;
  type?: ProductField["type"];
  value: string;
}
function rangeValue(low: string, high: string, upTo: boolean) {
  if (high && (!low || (upTo && ZERO.test(low)))) return `up to ${high}`;
  return low && high ? `${low} to ${high}` : low;
}
/**
 * One row per field, except a "..., from" / "..., to" pair of numbers, which
 * reads as one row ("373 to 428"). A lone end reads "up to" or the number.
 */
function rowsOf(fields: ProductField[], values: Record<string, string>) {
  const rows: ProductRow[] = [];
  const merged = new Set<string>();
  const textOf = (key: string) =>
    isRainChanceNotGiven(key, values[key]) ? "" : (values[key]?.trim() ?? "");
  for (const f of fields) {
    if (merged.has(f.key)) continue;
    const base = RANGE_FROM.exec(f.label)?.[1];
    const max = base
      ? fields.find((g) => g.label === `${base}, to` && g.section === f.section)
      : undefined;
    const value = max
      ? rangeValue(textOf(f.key), textOf(max.key), UP_TO_HINT.test(f.label))
      : textOf(f.key);
    if (max) merged.add(max.key);
    if (value) {
      rows.push({
        key: f.key,
        label: max && base ? base.replace(EDITOR_HINT, "") : f.label,
        type: f.type,
        value,
      });
    }
  }
  return rows;
}
export interface ProductSection {
  heading: string;
  rows: ProductRow[];
}
/** What an issued product says, section by section, without its empty fields. */
export function productSections(content: ProductContent): ProductSection[] {
  const fields = presentationFields(content.kind);
  const sections = [...new Set(fields.map((f) => f.section))].map(
    (heading) => ({
      heading,
      rows: rowsOf(
        fields.filter((f) => f.section === heading),
        content.values
      ),
    })
  );
  if (content.kind === "climate-bulletin")
    sections.push({
      heading: "Earlier format",
      rows: LEGACY_CLIMATE_FIELDS.flatMap(({ key, label }) => {
        const value = content.values[key];
        return value?.trim() ? [{ key, label, type: "textarea", value }] : [];
      }),
    });
  return sections.filter((section) => section.rows.length > 0);
}
export function ProductContentView({
  content,
  showTitle = true,
}: {
  content: ProductContent;
  showTitle?: boolean;
}) {
  const SectionHeading = showTitle ? "h3" : "h2";
  return (
    <article className="space-y-6">
      {showTitle && (
        <h2 className="text-xl font-semibold">{productTitle(content.kind)}</h2>
      )}
      {productSections(content).map(({ heading, rows }) => (
        <section className="space-y-3" key={heading}>
          <SectionHeading className="border-b pb-2 font-semibold">
            {heading}
          </SectionHeading>
          <dl className="grid gap-4 sm:grid-cols-2">
            {rows.map((row) => (
              <div
                className={
                  row.type === "textarea" ? "sm:col-span-2" : undefined
                }
                key={row.key}
              >
                <dt className="text-muted-foreground text-sm">{row.label}</dt>
                <dd className="break-words whitespace-pre-wrap">
                  {row.value.replace(DATE_SEPARATOR, "$1 ")}
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </article>
  );
}
