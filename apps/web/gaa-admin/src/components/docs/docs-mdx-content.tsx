import * as React from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as ReactDOM from "react-dom";
import { docsLoaders } from "../../../.content-collections/docs-modules/index.js";
import {
  DocsButton,
  DocsLink,
  Guides,
  HeroPattern,
  Libraries,
  Note,
  Resources,
  Table,
} from "./docs-components";
import { DocsProse } from "./docs-prose";
import { WarningDesk } from "./warning-desk";

const components = {
  a: DocsLink,
  Button: DocsButton,
  Guides,
  HeroPattern,
  Libraries,
  Note,
  Resources,
  table: Table,
  WarningDesk,
  wrapper: DocsProse,
};

/**
 * Renders a page compiled at build time (content-collections.ts). The page is
 * a plain module called with the React scope: no eval, so it runs on Workers.
 */
export function DocsMdxContent({ path }: { path: string }) {
  const load = docsLoaders[path];
  if (!load) {
    return null;
  }
  const Page = load(React, ReactDOM, jsxRuntime).default;
  return <Page components={components} />;
}
