import "server-only";

import { authoredProductsSchema } from "@barrelsgd/api-client";
import { mayOpen } from "@/lib/may-open";

/** Who may author the Climate Bulletin is decided by grade: there is no key to read. */
export function canOpenClimateBulletin(): Promise<boolean> {
  return mayOpen(
    "/wxproducts/products?kind=climate-bulletin&limit=1",
    authoredProductsSchema,
    "climate-bulletin-access"
  );
}
