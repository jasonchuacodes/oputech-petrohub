'use client';

import Decimal from 'decimal.js';
import { CirclePlus, Droplet, Minus, Plus, Trash2 } from 'lucide-react';
import { useWatch } from 'react-hook-form';
import { Button } from '~/components/ui/button';
import { Input } from '~/components/ui/input';
import { SheetMultiSelect } from '~/components/ui/sheet-multi-select';
import { Spinner } from '~/components/ui/spinner';
import { Textarea } from '~/components/ui/textarea';
import { cn } from '~/utils/cn';
import { useTenantMembersQuery } from '../../users/users.queries';
import type { ReportDetailRecord } from '../reports.queries';
import { FinancialEntrySheet } from './financial-entry-sheet';
import { useReportEditor } from './report-editor-context';
import { ReportSummaryRows } from './report-summary-rows';
import { formatMoney } from './utils';

export function ReportDetailsPanel() {
  const { canEdit, financialEntryEditor, financialEntryTarget, closeFinancialEntry } =
    useReportEditor();

  return (
    <div
      id="report-detail-panel"
      role="tabpanel"
      aria-labelledby="report-detail-tab"
      className="mt-5 flex flex-col gap-5 pb-5"
    >
      <SummaryCard />
      {canEdit && <FinancialShortcuts />}
      <AssigneesSection />
      <FinancialSection kind="income" />
      <FinancialSection kind="expense" />
      <RemarksSection />
      {financialEntryEditor.open && financialEntryTarget && (
        <FinancialEntrySheet
          key={`${financialEntryTarget.kind}:${financialEntryTarget.index ?? 'new'}`}
          kind={financialEntryTarget.kind}
          index={financialEntryTarget.index}
          onClose={closeFinancialEntry}
        />
      )}
    </div>
  );
}

function AssigneesSection() {
  const { canEdit, form, report, tenantId, pending } = useReportEditor();
  const tenantMembers = useTenantMembersQuery(tenantId);
  const assigneeIds = useWatch({ control: form.control, name: 'assigneeIds' }) ?? [];

  if (!canEdit) {
    return (
      <section>
        <div className="flex min-h-10 items-center">
          <h2 className="font-sans text-sm font-semibold tracking-[0.14em] text-text-heading uppercase">
            Assignees
          </h2>
        </div>
        <div className="rounded-md bg-card p-4 shadow-card">
          {report.assignees.length === 0 ? (
            <p className="text-sm text-text-tertiary">No assignees.</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm">
              {report.assignees.map((assignee) => (
                <li key={assignee.userId} className="text-text-heading">
                  {assignee.fullName}
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>
    );
  }

  const options = buildAssigneeOptions(tenantMembers.data, report, assigneeIds);

  return (
    <section>
      <div className="flex min-h-10 items-center">
        <h2 className="font-sans text-sm font-semibold tracking-[0.14em] text-text-heading uppercase">
          Assignees
        </h2>
      </div>
      <div className="rounded-md bg-card p-4 shadow-card">
        <SheetMultiSelect
          label="Assignees"
          title="Assign employees"
          variant="field"
          summary="count"
          placeholder="None assigned"
          disabled={pending || tenantMembers.isPending}
          options={options}
          value={assigneeIds}
          onValueChange={(next) =>
            form.setValue('assigneeIds', next, { shouldDirty: true, shouldValidate: true })
          }
        />
        <p className="mt-2 text-xs text-text-tertiary">
          Required before submission.
        </p>
      </div>
    </section>
  );
}

function buildAssigneeOptions(
  available: ReadonlyArray<{ id: string; fullName: string }> | undefined,
  report: ReportDetailRecord,
  currentIds: readonly string[],
): Array<{ value: string; label: string }> {
  const seen = new Set<string>();
  const options: Array<{ value: string; label: string }> = [];
  for (const user of available ?? []) {
    if (seen.has(user.id)) continue;
    seen.add(user.id);
    options.push({ value: user.id, label: user.fullName });
  }
  for (const id of currentIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    const name = report.assignees.find((assignee) => assignee.userId === id)?.fullName ?? 'Unknown';
    options.push({ value: id, label: `${name} (unavailable)` });
  }
  return options;
}

function RemarksSection() {
  const {
    report,
    canEditRemarks,
    remarks,
    setRemarks,
    remarksDirty,
    remarksValid,
    remarksError,
    remarksPending,
    pending,
    saveRemarks,
    editingSubmitted,
  } = useReportEditor();

  return (
    <section>
      <div className="flex min-h-10 items-center">
        <h2 className="font-sans text-sm font-semibold tracking-[0.14em] text-text-heading uppercase">
          Remarks
        </h2>
      </div>
      <div className="rounded-md bg-card p-4 shadow-card">
        {canEditRemarks ? (
          <>
            <Textarea
              aria-label="Report remarks"
              value={remarks}
              maxLength={1000}
              placeholder="Add report remarks."
              aria-invalid={!remarksValid}
              disabled={remarksPending}
              onChange={(event) => setRemarks(event.target.value)}
            />
            <div className="mt-3 flex items-center justify-between gap-3">
              <span className={cn('text-xs text-text-tertiary', !remarksValid && 'text-destructive')}>
                {remarksError ?? `${remarks.length}/1,000 characters`}
              </span>
              {!editingSubmitted && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={!remarksDirty || !remarksValid || pending}
                  onClick={() => void saveRemarks()}
                >
                  {remarksPending && <Spinner className="size-4" />}
                  {remarksPending ? 'Saving…' : 'Save remarks'}
                </Button>
              )}
            </div>
          </>
        ) : (
          <p className={cn('whitespace-pre-wrap text-sm', !report.remarks && 'text-text-tertiary')}>
            {report.remarks || 'No remarks added.'}
          </p>
        )}
      </div>
    </section>
  );
}

function FinancialShortcuts() {
  const { openFinancialEntry, openLubricantSale } = useReportEditor();

  return (
    <section aria-label="Report shortcuts">
      <div className="grid grid-cols-3 gap-3">
        <button
          type="button"
          className="flex min-h-24 flex-col items-center justify-start gap-2 rounded-md bg-card px-2 py-3 text-center shadow-card outline-none transition-shadow hover:shadow-md focus-visible:ring-3 focus-visible:ring-ring/30"
          onClick={() => openFinancialEntry('income')}
        >
          <span className="flex size-11 items-center justify-center rounded-full border border-primary/25 text-primary">
            <Plus aria-hidden="true" className="size-6" />
          </span>
          <span className="text-xs font-medium text-primary">Add income</span>
        </button>
        <button
          type="button"
          className="flex min-h-24 flex-col items-center justify-start gap-2 rounded-md bg-card px-2 py-3 text-center shadow-card outline-none transition-shadow hover:shadow-md focus-visible:ring-3 focus-visible:ring-ring/30"
          onClick={() => openFinancialEntry('expense')}
        >
          <span className="flex size-11 items-center justify-center rounded-full border border-primary/25 text-primary">
            <Minus aria-hidden="true" className="size-6" />
          </span>
          <span className="text-xs font-medium text-primary">Add expense</span>
        </button>
        <button
          type="button"
          className="flex min-h-24 flex-col items-center justify-start gap-2 rounded-md bg-card px-2 py-3 text-center shadow-card outline-none transition-shadow hover:shadow-md focus-visible:ring-3 focus-visible:ring-ring/30"
          onClick={() => openLubricantSale()}
        >
          <span className="flex size-11 items-center justify-center rounded-full border border-primary/25 text-primary">
            <Droplet aria-hidden="true" className="size-6" />
          </span>
          <span className="text-xs font-medium text-primary">Add lubes</span>
        </button>
      </div>
    </section>
  );
}

type EntryField = {
  id: string;
  fieldKey: string;
  description: string;
  notes: string;
  amount: string;
  recurringIncomeFieldId: string | null;
};

function FinancialSection({ kind }: { kind: 'income' | 'expense' }) {
  const { canEdit, form, income, expenses, preview, report, openFinancialEntry } =
    useReportEditor();
  const title = kind === 'income' ? 'Income' : 'Expense';
  const fieldArray = kind === 'income' ? income : expenses;
  const fields: EntryField[] = fieldArray.fields;
  const visibleFields = fields
    .map((field, index) => ({ field, index }))
    .filter(
      ({ field }) =>
        !(
          report.status === 'submitted' &&
          kind === 'income' &&
          field.recurringIncomeFieldId &&
          isZeroAmount(field.amount)
        ),
    );
  const total = kind === 'income' ? preview.income : preview.expenses;

  return (
    <section>
      <div className="flex min-h-10 items-center justify-between">
        <h2 className="font-sans text-sm font-semibold tracking-[0.14em] text-text-heading uppercase">
          {title}
        </h2>
      </div>
      <div className="overflow-hidden rounded-md bg-card px-4 shadow-card">
        {visibleFields.map(({ field, index }) => {
          const recurring = kind === 'income' && Boolean(field.recurringIncomeFieldId);
          return canEdit ? (
            <div
              key={field.fieldKey}
              className={cn(
                'grid items-center gap-3 border-b border-border/60 py-3 wide:py-1',
                recurring
                  ? 'grid-cols-[minmax(0,1fr)_minmax(7rem,0.8fr)]'
                  : 'grid-cols-[minmax(0,1fr)_minmax(7rem,0.8fr)_2.75rem]',
              )}
            >
              {recurring ? (
                <span className="min-w-0 truncate text-text-heading">{field.description}</span>
              ) : (
                <Input
                  readOnly
                  aria-label={`${title} description: ${field.description}`}
                  value={field.description}
                  className="cursor-pointer hover:bg-surface-hover"
                  onClick={() => openFinancialEntry(kind, index)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') openFinancialEntry(kind, index);
                  }}
                />
              )}
              {recurring ? (
                <Input
                  aria-label={`${field.description} amount`}
                  inputMode="decimal"
                  placeholder="0.00"
                  className="text-right font-medium tabular-nums"
                  aria-invalid={Boolean(form.formState.errors.incomeEntries?.[index]?.amount)}
                  {...form.register(`incomeEntries.${index}.amount`)}
                />
              ) : (
                <Input
                  readOnly
                  aria-label={`${title} amount: ${formatMoney(field.amount)}`}
                  value={formatMoney(field.amount)}
                  className="cursor-pointer text-right font-medium tabular-nums hover:bg-surface-hover"
                  onClick={() => openFinancialEntry(kind, index)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') openFinancialEntry(kind, index);
                  }}
                />
              )}
              {!recurring && (
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  aria-label={`Remove ${field.description}`}
                  onClick={() => fieldArray.remove(index)}
                >
                  <Trash2 aria-hidden="true" />
                </Button>
              )}
            </div>
          ) : (
            <div
              key={field.fieldKey}
              className="flex min-h-14 items-center justify-between gap-4 border-b border-border/60 py-3 wide:min-h-9 wide:py-1"
            >
              <span className="min-w-0 text-text-heading">{field.description}</span>
              <span className="shrink-0 text-right font-medium tabular-nums text-text-heading">
                {formatMoney(field.amount)}
              </span>
            </div>
          );
        })}
        {visibleFields.length === 0 && (
          <p className="py-4 text-sm text-text-tertiary">No {kind} entries.</p>
        )}
        {canEdit && (
          <button
            type="button"
            className="flex min-h-12 w-full items-center gap-2 border-b border-border/60 text-sm font-medium text-status-success"
            onClick={() => openFinancialEntry(kind)}
          >
            <CirclePlus aria-hidden="true" className="size-5" />
            Add {kind}
          </button>
        )}
        <div className="flex min-h-14 items-center justify-between font-medium">
          <span>Total {kind}</span>
          <span className="tabular-nums">{formatMoney(total)}</span>
        </div>
      </div>
    </section>
  );
}

function isZeroAmount(value: string) {
  if (value === '') return true;
  try {
    return new Decimal(value).isZero();
  } catch {
    return false;
  }
}

export function SummaryCard({ compact = false }: { compact?: boolean }) {
  const { preview, report } = useReportEditor();

  return (
    <section className={cn('overflow-hidden rounded-md bg-card', !compact && 'shadow-card')}>
      <div className={compact ? 'p-3' : 'p-4'}>
        {!compact && (
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-sans text-sm font-semibold uppercase tracking-[0.14em] text-text-heading">
              Summary
            </h2>
            <ReportStatusBadge status={report.status} />
          </div>
        )}
        <ReportSummaryRows summary={preview} className={!compact ? 'mt-3' : undefined} />
      </div>
      {!compact && (
        <footer className="border-t border-border/60 px-4 py-3">
          <p className="text-sm text-text-secondary">
            Created by <span className="font-medium text-text-heading">{report.creatorName}</span>
          </p>
          <p className="mt-1 text-sm text-text-secondary">
            Assignees:{' '}
            {report.assignees.length === 0 ? (
              <span className="text-text-tertiary">None assigned</span>
            ) : (
              <span className="font-medium text-text-heading">
                {report.assignees.map((assignee) => assignee.fullName).join(', ')}
              </span>
            )}
          </p>
          {report.lastEditedByName && (
            <p className="mt-1 text-xs text-text-tertiary">
              Last edited by {report.lastEditedByName}
              {report.lastEditedAt ? ` · ${new Date(report.lastEditedAt).toLocaleString()}` : ''}
            </p>
          )}
        </footer>
      )}
    </section>
  );
}

function ReportStatusBadge({ status }: { status: ReportDetailRecord['status'] }) {
  const label = status === 'submitted' ? 'Submitted' : status === 'revoked' ? 'Revoked' : 'Draft';

  return (
    <span
      className={cn(
        'rounded-sm px-2.5 py-1 text-xs font-medium',
        status === 'submitted'
          ? 'bg-status-success/12 text-status-success'
          : status === 'revoked'
            ? 'bg-status-error/12 text-status-error'
            : 'bg-status-warning/12 text-status-warning',
      )}
    >
      {label}
    </span>
  );
}
