/** "formerly …" under the name of a renamed airport; nothing for the others. */
export function FormerName({ name }: { readonly name?: string | undefined }) {
  return name ? <p className="mt-1">formerly {name}</p> : null;
}
