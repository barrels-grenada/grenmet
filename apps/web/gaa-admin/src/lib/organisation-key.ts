/**
 * The key of a generated query, for one organisation. The organisation is a header that
 * the generated keys leave out, so without this the answer for one organisation is shown
 * for the next one a person chooses.
 */
export function organisationKey<Key extends readonly unknown[]>(
  key: Key,
  organisationId: string | null
): Key {
  return [...key, { organisationId }] as unknown as Key;
}
