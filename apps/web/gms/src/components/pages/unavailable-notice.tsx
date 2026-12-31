/** Shown instead of figures when the weather feed returns nothing or fails. */
export function UnavailableNotice({ product }: { product: string }) {
  return (
    <p className="ui-card text-body-base leading-body-base p-4" role="status">
      {product} cannot be retrieved right now. Check with the Grenada
      Meteorological Service for the latest information.
    </p>
  );
}
