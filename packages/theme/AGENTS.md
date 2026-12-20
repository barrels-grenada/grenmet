# @barrelsgd/theme — agent context

Brand-neutral display preferences: theme mode (light/dark/system), presets, layout, and fonts.

- `src/lib/`: `theme.ts` (mode and preset options), `preferences-*` (config, storage, store), cookie/local-storage helpers (`*.client.ts`), `server-actions.ts`, layout utils. `src/components/`: `preferences-provider.tsx`, `theme-boot.tsx` (prevents a flash of the wrong theme). `src/styles/presets/`: preset CSS.
- Consumers: gaa-admin (follows the device by default, `theme_mode: "system"`, #2506), gms (public site; `ThemeBootScript defaults={{ theme_mode: "system" }}`) and bookings. Per-app first-load values go through the `defaults` prop, an app that must differ (gms, the bookings studio: light) overrides it; the shared `PREFERENCE_DEFAULTS.theme_mode` is `"system"`.
- Stays brand-neutral: brand palettes come from the consuming app or `@barrelsgd/gms`. The brand preset is stored as `"default"` and labelled "Default". Never change a stored `value`: it would reset saved user preferences.
- Client-only modules end in `.client.ts`; don't import them from Server Components.
