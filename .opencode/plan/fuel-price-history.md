# Implementation plan — Fuel Product Price History

## Summary

Add a per-product price history management surface. Expose all `FuelPriceChange` entries for a product, allow admins to edit (unit price, effective date, effective hour) and hard-delete any entry regardless of status, and apply the same submitted-report/draft-staling invariants that today's `changeFuelPrice` and `cancelFuelPriceChange` apply. Introduce a "View price history" drill-in from the product actions that follows the `FuelDeliveryHistory` sub-list pattern (desktop table + mobile cards + per-row dropdown) and opens a nested `FuelPriceChangeSheet` for edits.

## Current behavior (cited)

- GraphQL only surfaces the single future entry: `FuelProduct.nextPriceChange` (`app/server/src/graphql/features/fuel-setup.graphql:31-32`).
- Mutations: `changeFuelPrice`, `cancelFuelPriceChange` only (`app/server/src/graphql/features/fuel-setup.graphql:8-9`).
- Price records: `FuelPriceChange { tenantId, productId, effectiveAt, effectiveDate, effectiveHour, unitPrice, recordedById, createdAt, updatedAt }` — no `revision`, no soft-delete marker (`app/server/src/modules/fuel-setup/schemas/fuel-price-change.schema.ts:4-34`).
- Concurrency: tenant-wide `FuelPriceState` lock (`fuel-setup.service.ts:244-250`) + `FuelProduct.revision` bump (`fuel-setup.service.ts:165-170`).
- "Current" unit price is derived from the latest `effectiveAt <= asOf` entry; `FuelProduct.unitPrice` is only the fallback (`fuel-setup.service.ts:478-497`).
- Mutation invariants:
  - `changeFuelPrice` rejects dates earlier than business date (`reports.service.ts:262-265`).
  - Rejects with `CONFLICT` when a `SUBMITTED, effective: true` report overlaps `[startAt, endAt)` of the change (`reports.service.ts:282-291`).
  - Marks overlapping `DRAFT, effective: true, stale: false` reports as `stale: true` and bumps revision (`reports.service.ts:293-304`).
  - `cancelFuelPriceChange` currently refuses past entries (`fuel-setup.service.ts:181-183`) and extends the affected window to the preceding slot when no boundary remains at the cancelled instant (`reports.service.ts:330-350`).
- Reports snapshot `unitPrice` at creation time (`reports.test.ts:381-386`), so editing an applied entry does not retroactively mutate existing report rows; it only affects future report creation and existing drafts.
- Client product UI exposes only `product.nextPriceChange` with a single cancel X (`app/client/src/features/tenants/fuel-setup/fuel-product-sheet.tsx:60-200`). Product actions live in the row dropdown and mobile actions sheet (`app/client/src/features/tenants/fuel-setup/index.tsx:723-766`, `index.tsx:877-906`).
- Sub-list UI precedent: `FuelDeliveryHistory` with mobile cards + desktop table + row dropdown + inline confirm dialog (`app/client/src/features/fuel-deliveries/fuel-delivery-history.tsx:60-125`).
- Nested sheet precedent: `Sheet` accepts `layer: 'default' | 'nested'` (`app/client/src/components/ui/sheet.tsx:28`); used by `product-select-sheet.tsx:8`, `lubricant-sale-sheet.tsx:187`, `tenant-picker.tsx:68`.
- `UsersService` already exposes `getFullName(user)` (`app/server/src/modules/users/users.service.ts:792`) and `UsersModule` already exports `UsersService` (`app/server/src/modules/users/users.module.ts:21`).

## Data model changes

`app/server/src/modules/fuel-setup/schemas/fuel-price-change.schema.ts`

Add two props to `FuelPriceChange`:

- `revision: number` — `@Prop({ required: true, default: 0, type: Number })`. Per-entry optimistic concurrency token.
- `updatedById?: Types.ObjectId` — `@Prop({ required: false, type: Types.ObjectId })`. Populated on edit; left empty on create.

Existing documents have no `revision` field; service code must treat a missing value as `0`.

## GraphQL API changes

Final SDL additions in `app/server/src/graphql/features/fuel-setup.graphql`:

```graphql
extend type Mutation {
  updateFuelPriceChange(input: UpdateFuelPriceChangeInput!): FuelProduct!
  deleteFuelPriceChange(input: DeleteFuelPriceChangeInput!): FuelProduct!
}

extend type FuelProduct {
  priceHistory: [FuelPriceChange!]!
}

extend type FuelPriceChange {
  id: ObjectId!
  productId: ObjectId!
  revision: Int!
  status: FuelPriceChangeStatus!
  recordedById: ObjectId!
  recordedByName: String!
  updatedById: ObjectId
  updatedByName: String
  createdAt: String!
  updatedAt: String!
}

enum FuelPriceChangeStatus { scheduled, applied }

input UpdateFuelPriceChangeInput {
  productId: ObjectId!
  priceChangeId: ObjectId!
  expectedPriceChangeRevision: Int!
  expectedProductRevision: Int!
  unitPrice: Decimal!
  effectiveDate: String!
  effectiveHour: Int!
}

input DeleteFuelPriceChangeInput {
  productId: ObjectId!
  priceChangeId: ObjectId!
  expectedPriceChangeRevision: Int!
  expectedProductRevision: Int!
}
```

Backward compatibility: additive only. `status` is derived (`effectiveAt <= now ? applied : scheduled`). `priceHistory` is newest-first by `effectiveAt desc, createdAt desc, _id desc`.

## Server implementation steps

### 1. `app/server/src/modules/fuel-setup/schemas/fuel-price-change.schema.ts`

Add `revision` (`@Prop({ required: true, default: 0 })`) and optional `updatedById`.

### 2. `app/server/src/modules/fuel-setup/fuel-setup.schemas.ts`

- `updateFuelPriceChangeInputSchema`: `productId`, `priceChangeId` (both `z.instanceof(Types.ObjectId)`), `expectedPriceChangeRevision: z.number().int().min(0)`, `expectedProductRevision: z.number().int().min(0)`, `unitPrice: priceSchema`, `effectiveDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/)`, `effectiveHour: z.number().int().min(0).max(23)`; `.strict()`.
- `deleteFuelPriceChangeInputSchema`: same shape minus the mutable fields.

### 3. `app/server/src/modules/fuel-setup/fuel-setup.service.ts`

- Extend `FuelPriceChangeRecord` to include `revision`, optional `updatedById`.
- `listPriceHistory(tenantId, productId, session?)` — sorted `{ effectiveAt: -1, createdAt: -1, _id: -1 }`.
- `updatePriceChange(tenantId, actorId, input, newEffectiveAt, session)`:
  - Load product (matching `_id`, `tenantId`, `status: ACTIVE`, `revision: input.expectedProductRevision`); reuse conflict pattern from `changePrice` (`fuel-setup.service.ts:139-150`).
  - Load target `FuelPriceChange`; `NotFoundException('Fuel price change not found.')` if absent; `ConflictException('The price change was updated. Refresh and try again.')` on revision mismatch (treat missing `revision` as 0).
  - Capture `oldEffectiveAt`.
  - `findOneAndUpdate({ _id, tenantId, productId, revision: expected })` with `$set: { effectiveAt, effectiveDate, effectiveHour, unitPrice: decimal128(input.unitPrice), updatedById: actorId }, $inc: { revision: 1 }`.
  - Bump `FuelProduct.revision`.
  - Return `{ product, oldEffectiveAt, newEffectiveAt }`.
- `deletePriceChange(tenantId, input, session)`:
  - Same product-revision check; verify entry revision; capture `effectiveAt`.
  - `deleteOne({ _id, tenantId, productId, revision: expected })`; conflict on `deletedCount !== 1`.
  - Bump product revision.
  - Return `{ product, effectiveAt }`.
- Keep `cancelPriceChange`, `priceBoundaries`, `hasPriceBoundary` intact.

### 4. `app/server/src/modules/reports/reports.service.ts`

Add two orchestration methods mirroring `changeFuelPrice`/`cancelFuelPriceChange` (`reports.service.ts:257-370`).

- `updateFuelPriceChange(tenant, actorId, input)`:
  - Reject if `input.effectiveDate < businessDateFor(tenant.timezone)`.
  - `newEffectiveAt = localHourToInstant(input.effectiveDate, input.effectiveHour, tenant.timezone)`.
  - `withTransaction`:
    - `fuelSetup.lockPricePlan`.
    - `{ product, oldEffectiveAt, newEffectiveAt } = fuelSetup.updatePriceChange(...)`.
    - For each of `oldEffectiveAt` and `newEffectiveAt`, build affected-interval predicate equivalent to `reports.service.ts:335-350`. The "preceding slot coalesces" branch applies to `oldEffectiveAt` iff `!await fuelSetup.hasPriceBoundary(tenantId, oldEffectiveAt, session)` after the edit; never applies to `newEffectiveAt`.
    - Submitted-report overlap → `ConflictException('A submitted report depends on this price change. Revert it before editing.')`.
    - Mark overlapping drafts stale.
  - Return hydrated product via `fuelSetup.list`/`withPrices`/`nextPriceChanges` idiom.
- `deleteFuelPriceChange(tenant, input)`:
  - Same shape; include preceding-slot branch when `!hasPriceBoundary(..., effectiveAt, session)`.

### 5. `app/server/src/modules/fuel-setup/fuel-setup.resolver.ts`

- `@Mutation('updateFuelPriceChange')` and `@Mutation('deleteFuelPriceChange')` — admin-guarded, Zod-validated, delegate to `reports.*`.
- New `@Resolver('FuelProduct')` class with `@ResolveField('priceHistory')` guarded by `...tenantGuards`; uses `@CurrentTenant()` + `@Parent()`; calls `fuelSetup.listPriceHistory(...)` then `users.findNamesByIds` for names; maps to GraphQL shape:
  ```
  {
    id: _id,
    productId,
    unitPrice: unitPrice.toString(),
    effectiveDate, effectiveHour,
    effectiveAt: effectiveAt.toISOString(),
    revision: revision ?? 0,
    recordedById,
    recordedByName: names.get(recordedById.toHexString()) ?? '',
    updatedById: updatedById ?? null,
    updatedByName: updatedById ? names.get(updatedById.toHexString()) ?? null : null,
    createdAt: createdAt.toISOString(),
    updatedAt: updatedAt.toISOString(),
    status: effectiveAt.getTime() <= Date.now() ? 'applied' : 'scheduled',
  }
  ```

### 6. `app/server/src/modules/users/users.service.ts`

Add `findNamesByIds(ids, session?)`:
- Dedupe by hex.
- `this.users.find({ _id: { $in: unique } }).select({ firstName: 1, lastName: 1, username: 1 }).lean().exec()`.
- Return `new Map(users.map((u) => [u._id.toHexString(), this.getFullName(u)]))`.

### 7. `app/server/src/modules/fuel-setup/fuel-setup.module.ts`

Import `UsersModule`; inject `UsersService` into the new `FuelProduct` field resolver.

### 8. Codegen

Re-run codegen for `app/server` and `app/client`.

## Client implementation steps

### 1. `app/client/src/features/tenants/graphql/fuel-setup.graphql`

- Fragment:
  ```graphql
  fragment FuelPriceChangeFields on FuelPriceChange {
    id productId unitPrice effectiveDate effectiveHour effectiveAt
    revision status
    recordedById recordedByName updatedById updatedByName
    createdAt updatedAt
  }
  ```
- Query (reuses `fuelSetup`; client picks the product by id):
  ```graphql
  query FuelProductPriceHistory {
    fuelSetup { products { id priceHistory { ...FuelPriceChangeFields } } }
  }
  ```
  Flag: if histories grow large per product, split into a top-level `fuelProductPriceHistory(productId)` query later.
- Mutations: `UpdateFuelPriceChange`, `DeleteFuelPriceChange`, both returning `FuelProductFields`.

### 2. `app/client/src/features/tenants/fuel-setup.queries.ts`

- `fuelProductPriceHistoryKey(tenantId, productId) = ['fuel-setup', tenantId, 'price-history', productId] as const`; `useFuelProductPriceHistoryQuery(tenantId, productId)`.
- `useUpdateFuelPriceChangeMutation(tenantId)` and `useDeleteFuelPriceChangeMutation(tenantId)` mirroring `useChangeFuelPriceMutation` (`fuel-setup.queries.ts:69-81`); on success invalidate `fuelSetupKey(tenantId)`, every `['fuel-setup', tenantId, 'price-history']`, and `reportKeys.all(tenantId)`.

### 3. `app/client/src/features/tenants/fuel-setup/fuel-product-price-history-sheet.tsx` (new)

- Props: `{ tenantId, timezone, product, onClose }`.
- `SetupSheet` with `title="Price history"`, `description={product.name}`, `icon={Fuel}`.
- Mobile cards + desktop table + row `DropdownMenu` cloning `FuelDeliveryHistory` (`fuel-delivery-history.tsx:60-98`). Columns: Effective / Unit price / Status / Recorded by / Actions.
- Status pill styled like `Status` in `fuel-setup/index.tsx:1003-1016`.
- Edit → sets `editor`; renders `<FuelPriceChangeSheet layer="nested" ... />`.
- Delete → sets `deleting`; renders `<ConfirmationDialog variant="danger" ... />`; on confirm call `deleteFuelPriceChange.mutateAsync({ productId, priceChangeId: entry.id, expectedPriceChangeRevision: entry.revision, expectedProductRevision: product.revision })`, toast success.
- Conflict toast: "A submitted report depends on this change. Refresh and try again."
- Sheet itself stays `layer="default"`.

### 4. `app/client/src/features/tenants/fuel-setup/fuel-price-change-sheet.tsx` (new)

- Props: `{ tenantId, timezone, product, entry, onClose }`.
- `SetupSheet` with `layer="nested"`, `title="Edit price change"`, `description={product.name}`, `icon={Fuel}`.
- React-hook-form with Zod schema `fuelPriceChangeFormSchema` (`unitPrice`, `effectiveDate`, `effectiveHour`).
- Controls copied from `fuel-product-sheet.tsx:246-291`: Input for price, `DateTimePicker hourOnly` for the effective datetime, seeded from `${entry.effectiveDate}T${String(entry.effectiveHour).padStart(2,'0')}:00`.
- Submit → `updateFuelPriceChange.mutateAsync(...)`; toast + close on success; `form.setError('root')` on failure.
- Footer mirrors `fuel-product-sheet.tsx:296-308`.

### 5. `app/client/src/features/tenants/fuel-setup/index.tsx`

- `const [priceHistoryFor, setPriceHistoryFor] = useState<FuelProductFieldsFragment>()`.
- In `FuelProductRowActions` (`index.tsx:877-906`), add a `DropdownMenuItem` "View price history" before "Deactivate product"; thread `onViewHistory` through `productColumns` (`index.tsx:220-226`).
- In the mobile product actions `SetupSheet` (`index.tsx:723-766`), add a `<Button variant="outline">` "View price history" between Edit and Deactivate; it closes the actions sheet and opens the history sheet.
- Render `{priceHistoryFor && <FuelProductPriceHistorySheet .../>}` near existing sheet renders (`index.tsx:681-721`).
- Import `History` from lucide-react and the new component.

### 6. `fuel-product-sheet.tsx`

No changes. Keep the "Scheduled price change" banner and quick cancel X.

## Testing strategy

### Server — `app/server/tests/app/mutations/fuel-price-history.test.ts` (new)

Modeled on `reports.test.ts:1-68` setup.

1. `fuelSetup { products { priceHistory } }` returns all entries newest-first with derived `status` and populated `recordedByName`/`updatedByName`.
2. `updateFuelPriceChange`:
   - Admin edits `unitPrice` on scheduled; `nextPriceChange` reflects it.
   - Admin edits `effectiveDate`/`effectiveHour` on scheduled; entry re-sorts.
   - Admin edits `unitPrice` on applied past entry when no submitted report overlaps; current price re-derives.
   - `effectiveDate < businessDate` → `INVALID_INPUT`.
   - Stale `expectedPriceChangeRevision` → `CONFLICT`.
   - Stale `expectedProductRevision` → `CONFLICT`.
   - `SUBMITTED` report overlapping old window → `CONFLICT`.
   - `SUBMITTED` report overlapping new window → `CONFLICT`.
   - Overlapping `DRAFT` marked stale.
   - Non-admin → `FORBIDDEN`.
3. `deleteFuelPriceChange`:
   - Admin deletes scheduled future entry.
   - Admin deletes applied past entry when no submitted report depends.
   - `SUBMITTED` report overlapping affected window → `CONFLICT`, including the "preceding slot coalesces" case (reuse setup from `reports.test.ts:352`).
   - Overlapping `DRAFT` marked stale.
   - Stale revisions → `CONFLICT`.
   - Non-admin → `FORBIDDEN`.

`reports.test.ts:352` is expected to pass unchanged. The narrow `nextPriceChange { unitPrice effectiveDate effectiveHour effectiveAt }` selection is unaffected by the additive fields.

Run:
```
cd app/server && pnpm test -- fuel-price-history
cd app/server && pnpm test -- reports
```

### Client

- `fuel-product-price-history-sheet.test.tsx` (new): mock queries, assert mobile+desktop markup, scheduled vs applied status pill, dropdown action labels.
- `fuel-price-change-sheet.test.tsx` (new): mock `useUpdateFuelPriceChangeMutation`, assert seeded form values, title "Edit price change", `layer="nested"` via mocked `SetupSheet`.
- `fuel-product-sheet.test.tsx` unchanged.

Run:
```
cd app/client && pnpm test -- fuel-product-price-history-sheet fuel-price-change-sheet fuel-product-sheet
```

## Rollout order

1. Server schema + service + resolver + `UsersService.findNamesByIds` + SDL.
2. Server tests.
3. Codegen (server + client).
4. Client query/mutation hooks.
5. Client components `FuelProductPriceHistorySheet`, `FuelPriceChangeSheet`.
6. Client wiring in `fuel-setup/index.tsx`.
7. Client tests.
8. Manual smoke.

## Success criteria

- `pnpm --filter server test` passes, including the new test file and the unchanged `reports.test.ts:352` scenario.
- `pnpm --filter client test` passes, including the two new tests.
- Typecheck clean across both packages.
- Schema diff is additive only.
- Manual smoke:
  - "View price history" appears on desktop dropdown and mobile actions sheet.
  - History renders as cards on mobile / table on desktop, newest first, with status pills and recorded-by names.
  - Edit opens nested sheet pre-filled; save updates history and `nextPriceChange` banner.
  - Delete prompts confirmation and removes the entry; current price re-derives.
  - Submitted-report conflict surfaces as a toast; no corruption.
  - Existing banner + quick cancel X still work.
