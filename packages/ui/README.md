# @barrelsgd/ui

Shared UI component library for all Barrels web apps. Built on [Base UI](https://base-ui.com) primitives with shadcn-style component patterns and the [Barrels design system](../../docs/design-system.md).

---

## Import pattern

Every component is a named export from its own path:

```ts
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Card,
  CardHeader,
  CardContent,
} from "@barrelsgd/ui/components/ui/card";
import { Input } from "@barrelsgd/ui/components/ui/input";
```

The `cn` utility (tailwind-merge + clsx) is available from:

```ts
import { cn } from "@barrelsgd/ui/lib/utils";
```

Use `cn` any time you need to merge Tailwind classes conditionally:

```tsx
<div className={cn("base-class", isActive && "active-class", className)} />;
```

---

## Available components

Each file in `src/components/ui/` is one component family, imported from
`@barrelsgd/ui/components/ui/<name>` (the folder is the full list):

`accordion`, `alert`, `alert-dialog`, `aspect-ratio`, `attachment`, `avatar`, `badge`, `breadcrumb`, `bubble`, `button`, `button-group`, `calendar`, `card`, `carousel`, `chart`, `checkbox`, `collapsible`, `combobox`, `command`, `context-menu`, `dialog`, `direction`, `drawer`, `dropdown-menu`, `empty`, `field`, `hover-card`, `icon-tile`, `input`, `input-group`, `input-otp`, `item`, `kbd`, `label`, `marker`, `menubar`, `message`, `native-select`, `navigation-menu`, `pagination`, `popover`, `progress`, `radio-group`, `resizable`, `scroll-area`, `select`, `separator`, `sheet`, `sidebar`, `skeleton`, `skip-link`, `slider`, `sonner`, `spinner`, `switch`, `table`, `tabs`, `textarea`, `toggle`, `toggle-group`, `tooltip`, `turnstile`.

Composed components that are not primitives (for example `AccountButton`) live
in `src/components/<name>.tsx`; see `AGENTS.md`.

---

## Button variants and sizes

`Button` is the most-used component. It has two prop axes:

```tsx
// variant: default | destructive | outline | secondary | ghost | link
// size:    default | xs | sm | lg | touch | icon | icon-xs | icon-sm | icon-lg

<Button>Default</Button>
<Button variant="outline">Outline</Button>
<Button variant="destructive" size="sm">Delete</Button>
<Button variant="ghost" size="icon"><TrashIcon /></Button>

// Render as a different element (e.g. an anchor or Link)
<Button asChild>
  <Link href="/dashboard">Go to dashboard</Link>
</Button>
```

---

## Design system tokens

All apps receive the design system's foundation block when they import `@barrelsgd/ui`. It provides `--gm-*` CSS custom properties, Tailwind v4 utility aliases (`text-gm-heading-md`, `h-gm-header`, etc.), and shadcn-compatible semantic tokens (`--primary`, `--background`, etc.).

Use tokens instead of hardcoded values. Run `pnpm design-system:audit` to find drift in your app.

Web UI uses Inter through `--gm-font-sans`. Official PDFs, bulletins, forms, and other fixed-output documents use Noto Sans through `--gm-font-document` and the `font-gm-document` utility. Keep A4/PDF sizing and document-specific typography in document templates, not in shared primitives.

Full token reference, the three-layer explanation, and compliance guide: [docs/design-system.md](../../docs/design-system.md).

---

## When to use `@barrelsgd/ui` vs a local component

**Use `@barrelsgd/ui`** for general-purpose UI primitives: buttons, cards, inputs, dialogs, tables, etc. If the component would make sense in any app, it belongs in the shared library.

**Use a local component** for app-specific UI: a weather product card, a forecast strip, a roster table row. App-specific components can import and compose `@barrelsgd/ui` primitives but shouldn't live in the shared package until they're genuinely reusable.

If you find yourself reimplementing a button or input from scratch in an app, stop and use `@barrelsgd/ui`.

---

## Adding a new component to `@barrelsgd/ui`

1. Add the component file to `packages/ui/src/components/ui/<name>.tsx`
2. Follow the existing pattern: named exports, `cn` for className merging, `data-slot` attribute on the root element
3. No `forwardRef` — React 19 passes `ref` as a prop directly
4. Import it in the consuming app using the full path (`@barrelsgd/ui/components/ui/<name>`)
5. There is no barrel export — each component has its own path

---

## Slot

The `Slot` utility (used internally by `Button` via `asChild`) is available if you need it:

```ts
import { Slot } from "@barrelsgd/ui/lib/slot";
```

`Slot` merges its props onto its single child element. It's how `asChild` works — instead of rendering a `<button>`, it renders whatever you pass as the child with the button's props merged in.
