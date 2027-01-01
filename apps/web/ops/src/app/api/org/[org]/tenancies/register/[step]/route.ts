import { post, stepRoute } from "@/lib/step-route";
import {
  changeCompanySchema,
  changeUnitSchema,
  contactsSchema,
  draftSchema,
  listSchema,
  newCompanySchema,
  newUnitSchema,
  removeSchema,
} from "@/lib/tenancies/inputs";
import { contactRefusalPage, tenancyFormPage } from "@/lib/tenancies/pages";
import {
  addCompany,
  addList,
  addUnit,
  changeCompany,
  changeUnit,
  draft,
  removeUnit,
  saveContacts,
} from "@/lib/tenancies/registers";

export const dynamic = "force-dynamic";

/** What is kept beside the tenancies. FastAPI checks the permission of each. */
const FORMS = new Map([
  ["company-edit", post(changeCompanySchema, "tenancy-company", changeCompany)],
  ["company-new", post(newCompanySchema, "tenancy-company", addCompany)],
  [
    "contacts",
    post(contactsSchema, "tenancy-contacts", saveContacts, contactRefusalPage),
  ],
  ["draft", post(draftSchema, "tenancy-draft", draft)],
  ["list", post(listSchema, "tenancy-list", addList)],
  ["unit-edit", post(changeUnitSchema, "tenancy-unit", changeUnit)],
  ["unit-new", post(newUnitSchema, "tenancy-unit", addUnit)],
  ["unit-remove", post(removeSchema, "tenancy-unit-remove", removeUnit)],
]);

const register = stepRoute("tenancies", FORMS, tenancyFormPage);

export const POST = (
  request: Request,
  { params }: { params: Promise<{ org: string; step: string }> }
) =>
  register(request, {
    params: params.then((given) => ({ ...given, id: "register" })),
  });
