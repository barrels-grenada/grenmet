// Shared by the eRegister journey's setup project and config. Index = the
// storage-state file the setup project writes (tests/kit). 0 and 1 are the HR
// journey accounts, 2 is the CAP journey (#3177), so this takes the next free one.

export const ORIGIN = "http://localhost:3001";
export const REGISTER_ACCOUNT_INDEX = 3;

export const REGISTER_OBSERVER = {
  index: 4,
  account: {
    email: "e2e.eregister.observer@example.com",
    password: "e2e-eregister-pass-123",
  },
};

export const REGISTER_REVIEWER = {
  index: 5,
  account: {
    email: "e2e.eregister.reviewer@example.com",
    password: "e2e-eregister-pass-123",
  },
};
