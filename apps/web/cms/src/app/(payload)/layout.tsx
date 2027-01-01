import { PublicEnvScript } from "@barrelsgd/ui/components/public-env-script";
import config from "@payload-config";
import "@payloadcms/next/css";
import { handleServerFunctions, RootLayout } from "@payloadcms/next/layouts";
import { buildFormStateHandler } from "@payloadcms/ui/utilities/buildFormState";
import type { ServerFunction, ServerFunctionClient } from "payload";
import type { ReactNode } from "react";
import { lockingFormState } from "../../lib/form-state";
import { importMap } from "./admin/importMap";

const serverFunctions = {
  "form-state": lockingFormState(buildFormStateHandler as ServerFunction),
};

const serverFunction: ServerFunctionClient = async (args) => {
  "use server";
  return handleServerFunctions({
    ...args,
    config,
    importMap,
    serverFunctions,
  });
};
export default function Layout({ children }: { children: ReactNode }) {
  return (
    <RootLayout
      config={config}
      importMap={importMap}
      serverFunction={serverFunction}
    >
      <PublicEnvScript />
      {children}
    </RootLayout>
  );
}
