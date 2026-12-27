import { render } from "@testing-library/react";
import { expect, it, vi } from "vitest";

vi.mock("@/app/profile/actions", () => ({
  saveAddressAction: vi.fn(),
  saveDateOfBirthAction: vi.fn(),
  saveNameAction: vi.fn(),
  savePhoneAction: vi.fn(),
  savePreferredNameAction: vi.fn(),
  saveUsernameAction: vi.fn(),
}));

vi.mock("@/app/staff-access/actions", () => ({
  requestStaffAccessAction: vi.fn(),
}));

import { ANN, onAnnsPage } from "@/test/on-page";
import { CheckInSection } from "../rewards-panels";
import { StaffAccess } from "../staff-access";
import { AddressForm } from "./address-form";
import { DateOfBirthForm } from "./date-of-birth-form";
import { NameForm } from "./name-form";
import { PhoneForm } from "./phone-form";
import { PreferredNameForm } from "./preferred-name-form";
import { UsernameForm } from "./username-form";

const NO_ADDRESS = { address_line_1: "", address_line_2: "", parish: "" };

it.each([
  ["name", <NameForm firstName="" key="n" lastName="" />],
  ["preferred name", <PreferredNameForm key="p" preferredName="" />],
  ["phone", <PhoneForm key="t" phone="" />],
  ["address", <AddressForm address={NO_ADDRESS as never} key="a" />],
  ["venue check-in", <CheckInSection action={vi.fn()} key="c" />],
  ["staff access", <StaffAccess key="s" requestedAt={null} />],
  ["birth date", <DateOfBirthForm dateOfBirth="" key="d" locked={false} />],
  [
    "username",
    <UsernameForm
      changeAllowedUntil={null}
      current="kezia"
      key="u"
      state="first"
      suggestions={[]}
    />,
  ],
])("the %s form names the account its page was opened for", (_name, form) => {
  const { container } = render(form, onAnnsPage);
  const sent = new FormData(container.querySelector("form") ?? undefined);
  expect(sent.get("account")).toBe(ANN);
});
