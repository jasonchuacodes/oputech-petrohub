import Decimal from 'decimal.js';
import type { ReportDetailRecord } from '../reports.queries';
import type { ReportDetailFormValues } from './report-detail.schema';

export type ReportPreview = {
  income: string;
  expenses: string;
  cashFuelSales: string;
  pumpSales?: string;
  overShort?: string;
  lubricantSales: string;
  disposalsComplete: boolean;
  hasAssignees: boolean;
  hasLubricantSales: boolean;
  readings: Array<{ net?: string; sales?: string }>;
};

type PreviewValues = {
  incomeEntries?: Array<{ amount?: string }>;
  expenseEntries?: Array<{ amount?: string }>;
  lubricantSales?: Array<{ amount?: string }>;
  disposalReadings?: Array<{ closingReading?: string; calibration?: string }>;
  assigneeIds?: ReadonlyArray<string | undefined>;
};

export function cloneFormValues(values: ReportDetailFormValues): ReportDetailFormValues {
  return {
    incomeEntries: values.incomeEntries.map((entry) => ({ ...entry })),
    expenseEntries: values.expenseEntries.map((entry) => ({ ...entry })),
    lubricantSales: values.lubricantSales.map((sale) => ({ ...sale })),
    disposalReadings: values.disposalReadings.map((reading) => ({ ...reading })),
    assigneeIds: [...values.assigneeIds],
  };
}

export function formValuesEqual(left: ReportDetailFormValues, right: ReportDetailFormValues) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function toFormValues(report: ReportDetailRecord): ReportDetailFormValues {
  return {
    incomeEntries: report.incomeEntries.map((entry) => ({
      ...entry,
      notes: entry.notes ?? '',
      amount: entry.recurringIncomeFieldId && new Decimal(entry.amount).isZero()
        ? ''
        : entry.recurringIncomeFieldId
          ? new Decimal(entry.amount).toFixed(2)
          : entry.amount,
    })),
    expenseEntries: report.expenseEntries.map((entry) => ({ ...entry, notes: entry.notes ?? '' })),
    lubricantSales: report.lubricantSales.map((sale) => ({ ...sale })),
    disposalReadings:
      report.disposals?.readings.map((reading) => ({
        meterId: reading.meterId,
        closingReading: reading.closingReading ?? '',
        calibration: reading.calibration,
      })) ?? [],
    assigneeIds: report.assignees.map((assignee) => assignee.userId),
  };
}

export function toSaveInput(report: ReportDetailRecord, values: ReportDetailFormValues) {
  if (!report.disposals) throw new Error('Disposal readings are unavailable');
  return {
    reportId: report.id,
    expectedReportRevision: report.revision,
    expectedDisposalRevision: report.disposals.revision,
    incomeEntries: values.incomeEntries.map((entry) => ({
      id: entry.id,
      description: entry.description,
      notes: entry.notes || null,
      amount: entry.recurringIncomeFieldId && entry.amount === '' ? '0' : entry.amount,
    })),
    expenseEntries: values.expenseEntries.map((entry) => ({
      id: entry.id,
      description: entry.description,
      notes: entry.notes || null,
      amount: entry.amount,
    })),
    lubricantSales: values.lubricantSales.map((sale) => ({
      id: sale.id,
      productId: sale.productId,
      quantity: sale.quantity,
    })),
    disposalReadings: values.disposalReadings.map((reading) => ({
      ...reading,
      closingReading: reading.closingReading || null,
    })),
    assigneeIds: values.assigneeIds,
  };
}

export function calculatePreview(
  report: ReportDetailRecord,
  values: PreviewValues,
): ReportPreview {
  const income = addAmounts(values.incomeEntries);
  const expenses = addAmounts(values.expenseEntries);
  const cashFuelSales = income.plus(expenses);
  const lubricantSales = addAmounts(values.lubricantSales);
  let disposalsComplete = Boolean(report.disposals?.readings.length);
  const readings = (report.disposals?.readings ?? []).map((reading, index) => {
    try {
      const value = values.disposalReadings?.[index];
      if (value?.closingReading === undefined || value.closingReading === '') {
        disposalsComplete = false;
        return {};
      }
      const closing = new Decimal(value.closingReading);
      const calibration = new Decimal(value.calibration || 0);
      const gross = closing.minus(reading.openingReading);
      const net = gross.minus(calibration);
      if (
        !closing.isFinite() ||
        !calibration.isFinite() ||
        calibration.isNegative() ||
        !gross.isFinite() ||
        gross.isNegative() ||
        net.isNegative()
      ) {
        disposalsComplete = false;
        return {};
      }
      return {
        net: net.toFixed(3),
        sales: net.times(reading.unitPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
      };
    } catch {
      disposalsComplete = false;
      return {};
    }
  });
  const pumpSales = disposalsComplete
    ? readings.reduce((total, reading) => total.plus(reading.sales ?? 0), new Decimal(0))
    : undefined;
  return {
    income: income.toFixed(2),
    expenses: expenses.toFixed(2),
    cashFuelSales: cashFuelSales.toFixed(2),
    lubricantSales: lubricantSales.toFixed(2),
    pumpSales: pumpSales?.toFixed(2),
    overShort: pumpSales ? cashFuelSales.minus(pumpSales).toFixed(2) : undefined,
    disposalsComplete,
    hasAssignees: (values.assigneeIds ?? []).length > 0,
    hasLubricantSales: (values.lubricantSales ?? []).length > 0,
    readings,
  };
}

function addAmounts(entries?: Array<{ amount?: string }>) {
  return (entries ?? []).reduce((total, entry) => {
    try {
      return entry.amount ? total.plus(entry.amount) : total;
    } catch {
      return total;
    }
  }, new Decimal(0));
}

export function formatMoney(value: string) {
  const [whole, fraction = '00'] = new Decimal(value === '' ? 0 : value).toFixed(2).split('.');
  return `₱${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction}`;
}

export function formatReading(value: string) {
  return new Decimal(value).toFixed(3);
}

export function formatCurrentReading(value?: string | null) {
  if (value === undefined || value === null || value === '') return '—';
  try {
    return formatReading(value);
  } catch {
    return value;
  }
}

export function formatDisposalVolume(value?: string | null) {
  if (value === undefined || value === null || value === '') return '—';
  try {
    return `${formatReading(value)} L`;
  } catch {
    return '—';
  }
}
