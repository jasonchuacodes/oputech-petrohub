'use client'

import { X } from 'lucide-react'
import { Spinner } from '~/components/ui/spinner'
import { useTenantsQuery } from '~/features/tenants/tenants.queries'
import { useAdminTenantAccessQuery } from '../users.queries'
import { TenantPicker, type TenantOption } from './tenant-picker'

/** Read-only pills of an administrator's current tenants (superadmin view). */
export function AdminTenantsReadOnly({ userId }: { userId: string }) {
  const access = useAdminTenantAccessQuery(userId, true)
  if (access.isPending) return <Spinner className="size-4" />
  if (access.isError) {
    return <p className="text-sm text-text-secondary">Unable to load tenant access.</p>
  }
  const options = access.data.map((item) => ({ id: item.tenantId, name: item.tenantName }))
  return <TenantPills options={options} value={options.map((option) => option.id)} readOnly />
}

/**
 * Controlled tenant pills for forms. Changes are only saved with the parent form.
 * `knownTenants` supplies names for assigned tenants missing from the tenant list (e.g. suspended).
 */
export function AdminTenantsField({
  value,
  onChange,
  disabled,
  error,
  knownTenants = [],
}: {
  value: readonly string[]
  onChange: (value: string[]) => void
  disabled?: boolean
  error?: string
  knownTenants?: readonly TenantOption[]
}) {
  const tenants = useTenantsQuery()
  if (tenants.isPending) return <Spinner className="size-4" />
  if (tenants.isError) {
    return <p className="text-sm text-text-secondary">Unable to load tenants.</p>
  }

  const options: TenantOption[] = tenants.data.map(({ tenant }) => ({ id: tenant.id, name: tenant.name }))
  for (const known of knownTenants) {
    if (!options.some((option) => option.id === known.id)) options.push(known)
  }

  return (
    <div className="space-y-2">
      <TenantPills
        options={options}
        value={value}
        disabled={disabled}
        onRemove={(tenantId) => onChange(removeTenant(value, tenantId))}
        onAdd={(tenantId) => onChange(addTenant(value, tenantId))}
      />
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

export function TenantPills({
  options,
  value,
  readOnly = false,
  disabled = false,
  onRemove,
  onAdd,
}: {
  options: readonly TenantOption[]
  value: readonly string[]
  readOnly?: boolean
  disabled?: boolean
  onRemove?: (tenantId: string) => void
  onAdd?: (tenantId: string) => void
}) {
  const names = new Map(options.map((option) => [option.id, option.name]))
  const available = availableTenants(options, value)
  const lastOne = value.length <= 1

  return (
    <ul className="flex flex-wrap items-center gap-2" aria-label="Assigned tenants">
      {value.map((tenantId) => {
        const name = names.get(tenantId) ?? 'Unknown tenant'
        return (
          <li
            key={tenantId}
            className="inline-flex h-8 items-center gap-1 rounded-full border border-border/70 bg-background pl-3 pr-1 text-sm text-text-heading"
          >
            <span className={readOnly ? 'pr-2' : undefined}>{name}</span>
            {!readOnly && (
              <button
                type="button"
                aria-label={`Remove ${name}`}
                title={lastOne ? 'An administrator needs at least one tenant.' : undefined}
                disabled={disabled || lastOne}
                className="flex size-6 items-center justify-center rounded-full text-text-secondary outline-none hover:bg-surface-hover focus-visible:ring-3 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-40"
                onClick={() => onRemove?.(tenantId)}
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            )}
          </li>
        )
      })}
      {!readOnly && available.length > 0 && (
        <li>
          <TenantPicker options={available} disabled={disabled} onSelect={(id) => onAdd?.(id)} />
        </li>
      )}
    </ul>
  )
}

export function availableTenants(options: readonly TenantOption[], value: readonly string[]) {
  return options.filter((option) => !value.includes(option.id))
}

export function addTenant(value: readonly string[], tenantId: string): string[] {
  return value.includes(tenantId) ? [...value] : [...value, tenantId]
}

/** Removes a tenant but never empties the list: an admin needs at least one tenant. */
export function removeTenant(value: readonly string[], tenantId: string): string[] {
  if (value.length <= 1) return [...value]
  return value.filter((id) => id !== tenantId)
}

export function hasTenantChanges(saved: readonly string[], draft: readonly string[]): boolean {
  if (saved.length !== draft.length) return true
  const set = new Set(saved)
  return draft.some((id) => !set.has(id))
}
