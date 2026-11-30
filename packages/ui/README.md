# @af/ui — the Nacre design system

Porcelain, ink and mother-of-pearl. React 19 components, tokens and styles for every web surface
(see `docs/brief/design.md` and the mockups in `docs/design/`).

## Setup

```tsx
// app/layout.tsx (once, in the root layout)
import '@af/ui/styles.css';

// app/providers.tsx ('use client')
import Link from 'next/link';
import { NacreProvider } from '@af/ui';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <NacreProvider locale="pt-BR" linkComponent={Link} timeZone="America/Sao_Paulo">
      {children}
    </NacreProvider>
  );
}
```

`NacreProvider` props: `locale` (pt-BR default, en, es), optional `theme`, `messages` (overrides for any
catalog string), `linkComponent` (used for every `href` in the system), `timeZone` (for "today" in
calendars), `toastDuration`. It also sets Phosphor icons to the Light weight and mounts the tooltip and
toast providers.

The styles self-host the fonts (Cardo 400/400 italic/700, Inter variable with the optical-size axis).

## Themes

- `clinic` (light, default on `:root`) and `theatre` (dark: 3D Studio, AR, scan, Copilot, Founder console).
- Set `<html data-theme="theatre">` for a whole page, or wrap a region: `<Theme theme="theatre">…</Theme>`.
- Components read only semantic `--af-*` variables, so they work in both themes. Overlays (selects, menus,
  dialogs, toasts) follow the theme of the region that opened them.
- Typed tokens: `import { themes, clinicPalette, anatomyPalette, pearlGradient } from '@af/ui/tokens'`.

## Text

No component hard-codes interface text: every built-in string (e.g. "Carregar mais", "Em breve",
"Alterações salvas", "simulação ilustrativa", aria labels) comes from `src/i18n/{pt-BR,en,es}.ts`.
Read them with `useUiText()`; every visible text also has an override prop.

## Icons

```tsx
import { House } from '@phosphor-icons/react';
import { Icon } from '@af/ui';
<Icon icon={House} />            // decorative, Light weight
<Icon icon={House} label="Início" />
```

Phosphor's React icons use context, so render them from client components (slots accept any `ReactNode`).

## Components

- **Brand:** `Logo`, `Wordmark` (BRAND_NAME from `@af/config/brand`, second word italic)
- **Type:** `Title`, `Emph`, `Eyebrow`, `Figure` (Inter Display), `Kbd`, `Divider`
- **Actions:** `Button` (primary, ghost, nacre, danger, quiet; md/sm; loading; `href`/`asChild`), `IconButton`, `DropdownMenu`, `Tooltip`
- **Containers and data:** `Card`, `Pill`, `PillTabs`/`PillTabsPanel`, `DataTable` (keyset paging), `MetricRow`, `KpiTile`, `Sparkline`, `AreaChart`, `ProgressBar`, `SpendBar`, `Timeline`, `Avatar`
- **Forms:** `Field`, `TextInput`, `Textarea`, `PasswordInput`, `NumberInput`, `MoneyInput` (integer cents), `Checkbox`, `RadioCardGroup`, `Toggle`, `ToggleRow`, `ToggleGrid`, `SegmentedControl`, `Select`, `DatePicker`/`Calendar` (ISO dates), `Slider`, `SearchField`
- **3D, AR, clinical:** `LayerRow`, `GlassPanel`, `CalloutLayer`, `SimulationWatermark`, `EstimatedBadge`
- **Chat and phone:** `ChatBubble`, `QuickReplyChips`, `BottomTabBar`
- **States and feedback:** `EmptyState`, `Skeleton`, `SkeletonText`, `ComingSoon`, `Spinner`, `useToast` (`success()` shows "Alterações salvas"), `Sheet`, `Modal`
- **App shell:** `AppShell`, `SideNav`, `SideNavSection`, `SideNavItem`, `TopBar`, `CopilotBar`, `useAppShell`

Overlays are controlled (`open`/`onOpenChange`) so the app can give each one its own URL; closing returns
focus to where the user was without scrolling.

## Gallery

`import { Gallery } from '@af/ui/gallery'` renders every component in both themes. The web app mounts it at
`/dev/ui` in development only.

## Scripts

```sh
pnpm --filter @af/ui typecheck
pnpm --filter @af/ui lint
pnpm --filter @af/ui test
```
