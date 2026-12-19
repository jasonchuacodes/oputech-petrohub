# Fuel price history — dashboard shortcut + discoverability

Follow-up to `.opencode/plan/fuel-price-history.md`. That plan shipped the per-product history screen reachable from the row/card actions. This one surfaces it so users can find it, and adds a dashboard entry point.

## Decisions in scope

1. Add a dashboard shortcut to the Products tab (not per-product).
2. Make "View price history" discoverable from the Products tab without digging into the `⋮` menu.

Out of scope: dashboard "Next: ..." subtitle on fuel tiles. Explicitly dropped.

## Current behavior (cited)

- Dashboard "Fuel prices today" card: `app/client/src/features/dashboard/admin-home/fuel-products.tsx:19-23` wraps content in `ContentSection` with only a `label`. Each tile has a `⋮` button that opens `FuelProductSheet` in `mode='price'` (quick edit) — no path from the dashboard into history.
- `ContentSection` exposes a `rightContent` slot (`app/client/src/components/ui/content-section.tsx` — `rightContent?: ReactNode`), used across the app for header-level actions.
- Fuel setup URL: `/fuel-setup` (`app/client/src/app/(protected)/(private)/fuel-setup/page.tsx`). Tabs are local state, Products is the default (`app/client/src/features/tenants/fuel-setup/index.tsx:93`). A plain link to `/fuel-setup` lands on Products.
- `FuelProductSheet`'s "Scheduled price change" banner at `app/client/src/features/tenants/fuel-setup/fuel-product-sheet.tsx:153-176` — currently a static panel with a cancel X. Shared by the fuel-setup edit flow (`mode='full'`) and the dashboard quick-edit (`mode='price'`).
- `FuelProductRowActions` dropdown at `app/client/src/features/tenants/fuel-setup/index.tsx:877-909` already has "View price history" at the first item (added by the earlier plan). Mobile actions `SetupSheet` at `index.tsx:723-766` already has a "View price history" button.
- Precedent for a `rightContent` link in a dashboard card: none in this file. Precedent for navigating via `next/link` in the dashboard area exists (any `Link` in `features/dashboard`). Keep this a `next/link` to preserve prefetch.

## Scope 1 — Dashboard shortcut

Change: `app/client/src/features/dashboard/admin-home/fuel-products.tsx`

- Pass `rightContent` to `ContentSection` as a `next/link` styled as a subtle inline action: `Manage prices →` pointing to `/fuel-setup`.
- Only render it when the current actor is an admin. `FuelProducts` currently has no role check, but the component is already only rendered from `AdminHomePage`, so no new guard needed. Keep the plain `href='/fuel-setup'`.
- No change to the card body, no change to the `⋮` quick-edit flow.

Acceptance:
- The dashboard "Fuel prices today" card shows `Manage prices →` to the right of the heading on all breakpoints.
- Clicking it navigates to `/fuel-setup`, which opens on the Products tab (current default behavior).
- The `⋮` quick-edit flow on each tile continues to work unchanged.

## Scope 2 — Discoverability inside the Products tab

### 2a. Make the "Scheduled price change" banner tappable

Change: `app/client/src/features/tenants/fuel-setup/fuel-product-sheet.tsx:153-176`

- The banner currently contains the next-change summary and the cancel X. Wrap the summary (`formatPrice` + `formatEffectiveHour` text) in a `button` that opens the price history sheet for this product.
- The X button stays; it still cancels the scheduled change (nothing about current behavior changes).
- To open the history sheet from inside the product sheet, pass a new optional callback `onViewHistory?: () => void` into `FuelProductSheet`.
  - In the fuel-setup page (`index.tsx`): wire `onViewHistory={() => { setProductEditor(null); setPriceHistoryProductId(product.id); }}` — close the product sheet, open the history sheet. No nested stacking is required here, so the UX is a swap.
  - In the dashboard card (`fuel-products.tsx`): wire `onViewHistory={() => { setProductEditorId(undefined); /* then navigate */ }}`. For the dashboard, we want the user to actually land on the history screen; the simplest route is to close the sheet and navigate to `/fuel-setup` with a hint so the Products tab opens the history sheet for the right product.
  - Cleanest implementation: accept `?priceHistoryProductId=<id>` on the fuel-setup page and open the history sheet for that id on mount. Keep the param local to this plan — no new navigation primitives.
- When `onViewHistory` is not provided (e.g. an edge future caller), omit the button and keep the banner non-interactive. Preserves backward safety.

Acceptance:
- Inside `FuelProductSheet`, the "Scheduled price change" banner shows the price + effective hour as a button with a hover/focus affordance. Keyboard-focusable. `aria-label="View price history"` on the button.
- Clicking it:
  - From the fuel-setup page flow: closes the product sheet and opens the history sheet for the same product.
  - From the dashboard quick-edit flow: closes the sheet and navigates to `/fuel-setup?priceHistoryProductId=<id>`; that page opens the history sheet for that product on mount.
- The X cancel action is preserved.
- When there is no scheduled change, the banner is not shown (current behavior) — no empty tap target.

Note: this also indirectly addresses "from dashboard → history for a specific product". Users without a scheduled change still have scope 2b.

### 2b. Visible History action on each product row/card

Change: `app/client/src/features/tenants/fuel-setup/index.tsx`

Desktop (`FuelProductRowActions` dropdown lives in the Actions cell at `index.tsx:220-226`):
- Keep `FuelProductRowActions` as-is (it already has the dropdown item). Add a second icon button next to it in the Actions cell: a `History` icon button that calls `onViewHistory()` directly. Same visual size and style as the existing `⋮` button; `aria-label="View price history for {product.name}"`.
- Result on desktop: two buttons in the Actions column — History icon (visible shortcut) and `⋮` (menu with Edit/History/Deactivate).

Mobile (card rendering is at `index.tsx:417-457`, mobile product actions open as a `SetupSheet` at `index.tsx:723-766`):
- On the product card, add a secondary icon button alongside the existing `⋮` card tap target: a `History` icon that opens the history sheet directly for that product. Same tap size as the row's existing buttons.
- Keep the actions `SetupSheet` entries unchanged. Users still get History there, but they don't need to open the sheet first.

Acceptance:
- Desktop product row shows two side-by-side icon buttons in the Actions column: History (direct) and `⋮` (menu). Both are 9×9 like today's `⋮`.
- Mobile product card shows a History icon button directly on the card next to the existing actions trigger.
- Both open the history sheet for the owning product via the same `setPriceHistoryProductId(product.id)` state already wired by the earlier plan.
- The redundant dropdown item in `FuelProductRowActions` remains (consistent surface for discoverability; cheap to keep).

## Implementation steps

1. `app/client/src/features/dashboard/admin-home/fuel-products.tsx`
   - Import `Link` from `next/link` and `ArrowRight` from `lucide-react` (or no icon — a simple `Manage prices →` text link reads fine).
   - Pass `rightContent={<Link href="/fuel-setup" className="...link styles...">Manage prices</Link>}` to `ContentSection`.
2. `app/client/src/features/tenants/fuel-setup/fuel-product-sheet.tsx`
   - Add optional `onViewHistory?: () => void` prop.
   - Wrap the scheduled-change summary in a `button` when `onViewHistory` is provided; otherwise render the plain `p` (today's behavior).
   - Ensure the cancel X stops propagation so clicking the X does not also trigger the tap into history.
3. `app/client/src/features/tenants/fuel-setup/index.tsx`
   - Add an extra icon button alongside `FuelProductRowActions` in the desktop columns' actions cell: `<Button size="icon" variant="ghost" aria-label={...} onClick={() => setPriceHistoryProductId(product.id)}><History/></Button>`.
   - Mirror it on the mobile product card.
   - Thread `onViewHistory` into the `FuelProductSheet` render near `index.tsx:681-689` so the banner can open the history sheet from within the fuel-setup flow (close the product sheet, open the history sheet).
   - Read `?priceHistoryProductId=<id>` on mount (via `useSearchParams` from `next/navigation`), set `priceHistoryProductId` once if present, and strip the param with `router.replace` so the deep link doesn't resurrect on close.
4. `app/client/src/features/dashboard/admin-home/fuel-products.tsx` (again)
   - Pass `onViewHistory={() => { setProductEditorId(undefined); router.push(`/fuel-setup?priceHistoryProductId=${encodeURIComponent(product.id)}`) }}` into the `FuelProductSheet` so the banner inside the dashboard quick-edit also leads somewhere useful.

## Testing

Server: no changes.

Client:
- Extend `app/client/src/features/dashboard/admin-home/fuel-products.test.tsx` if it exists, or add a new test, to assert the `Manage prices` link renders with `href="/fuel-setup"`. Static-markup assertion is sufficient.
- Extend `app/client/src/features/tenants/fuel-setup/fuel-product-sheet.test.tsx`:
  - When `onViewHistory` is passed and `nextPriceChange` exists, the scheduled-change region renders as a button with `aria-label="View price history"`.
  - When `onViewHistory` is not passed, the region renders as plain text with no button role.
  - The cancel X remains present and separate.
- Extend `app/client/src/features/tenants/fuel-setup/fuel-product-price-history-sheet.test.tsx` only if we want to assert the deep-link open behavior from `?priceHistoryProductId=` — simpler to leave that to manual smoke.

Run:
```
cd app/client && pnpm vitest run fuel-setup fuel-product-sheet fuel-products
```

## Rollout order

1. `FuelProductSheet` prop + banner button + cancel X propagation.
2. Fuel setup page: inline History icon on row/card, `onViewHistory` wiring, `?priceHistoryProductId` deep-link.
3. Dashboard card: `rightContent` link + `onViewHistory` navigation.
4. Tests.
5. Manual smoke:
   - Dashboard → click "Manage prices" → lands on Products tab.
   - Dashboard tile → `⋮` opens quick-edit → banner (when scheduled change exists) → navigates to history for the right product.
   - Products tab row/card → History icon opens history sheet directly.
   - Products tab row/card → `⋮` menu → "View price history" still works.
   - Edit a scheduled change, confirm banner stays interactive in subsequent visits.

## Success criteria

- `pnpm --filter client test` passes.
- `pnpm --filter client typecheck` clean.
- No change to server code, no regenerated GraphQL types.
- Manual smoke above all green.
