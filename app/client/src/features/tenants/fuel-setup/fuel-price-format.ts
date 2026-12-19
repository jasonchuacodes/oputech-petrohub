import { formatDateTimeValue } from '~/components/ui/date-time-picker'

export function formatPrice(value: string): string {
  const [whole, fraction = ''] = value.split('.')
  return `${whole}.${fraction.padEnd(2, '0').slice(0, 2)}`
}

/** `YYYY-MM-DDTHH:00`, the value shape used by DateTimePicker in hour-only mode. */
export function toDateTimeValue(effectiveDate: string, effectiveHour: number): string {
  return `${effectiveDate}T${String(effectiveHour).padStart(2, '0')}:00`
}

export function formatEffectiveHour(effectiveDate: string, effectiveHour: number): string {
  return formatDateTimeValue(toDateTimeValue(effectiveDate, effectiveHour), true)
}
