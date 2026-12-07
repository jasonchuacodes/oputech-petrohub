'use client';

import { CircleAlert, MoreVertical } from 'lucide-react';
import { Button } from '~/components/ui/button';
import { PageHeader } from '~/components/ui/page-header';
import { SectionTabs, type SectionTabOption } from '~/components/ui/section-tabs';
import { formatBusinessDate, formatShiftTime } from '../create-report-sheet';
import type { ReportDetailRecord } from '../reports.queries';
import { ReportDisposalsPanel } from './report-disposals';
import { ReportDetailsPanel } from './report-details';
import { ReportLubricantsPanel } from './report-lubricants';
import { LubricantSaleSheet } from './lubricant-sale-sheet';
import { ReportEditorDialogs, ReportEditorFooter } from './report-editor-actions';
import { ReportEditorProvider, useReportEditor } from './report-editor-context';

type ReportEditorProps = {
  report: ReportDetailRecord;
  tenantId: string;
  userId?: string;
  role: 'member' | 'admin' | 'superadmin';
};

type ReportTab = 'detail' | 'lubricants' | 'disposals';

const reportTabs = [
  { value: 'detail', label: 'Details', id: 'report-detail-tab', panelId: 'report-detail-panel' },
  {
    value: 'lubricants',
    label: 'Lubes',
    id: 'report-lubricants-tab',
    panelId: 'report-lubricants-panel',
  },
  {
    value: 'disposals',
    label: 'Disposals',
    id: 'report-disposals-tab',
    panelId: 'report-disposals-panel',
  },
] as const satisfies readonly SectionTabOption<ReportTab>[];

export function ReportEditor(props: ReportEditorProps) {
  return (
    <ReportEditorProvider {...props}>
      <ReportEditorLayout />
    </ReportEditorProvider>
  );
}

function ReportEditorLayout() {
  const { report, tab, setTab, actionError, canDelete, pending, reportActions, lubricantSaleEditor } =
    useReportEditor();

  return (
    <div className="flex min-h-full w-full flex-col">
      <form
        className="mx-auto flex w-full flex-1 flex-col px-5 pt-5 pb-8 md:max-w-4xl md:px-6 md:pt-6 wide:max-w-7xl wide:text-sm"
        onSubmit={(event) => event.preventDefault()}
      >
        <PageHeader
          title="Shift report"
          description={
            <>
              Review the report details for:
              <span className="mt-1 block font-medium text-status-warning">
                {report.shiftName} · {formatBusinessDate(report.businessDate)} · {formatShiftTime(report.interval)}.
              </span>
            </>
          }
          backHref="/report"
          backLabel="Back to reports"
          action={
            canDelete ? (
              <Button
                type="button"
                variant="ghost"
                size="icon"
                aria-label="Report actions"
                title="Report actions"
                disabled={pending}
                onClick={reportActions.onOpen}
              >
                <MoreVertical aria-hidden="true" className="size-5" />
              </Button>
            ) : undefined
          }
        />

        <ReportNotices />

        <SectionTabs
          ariaLabel="Report sections"
          tabs={reportTabs}
          value={tab}
          onValueChange={setTab}
          className="mt-5"
        />

        <div className="flex w-full flex-1 flex-col wide:max-w-2xl wide:self-start">
          {tab === 'detail' ? <ReportDetailsPanel /> : tab === 'lubricants' ? <ReportLubricantsPanel /> : <ReportDisposalsPanel />}

          {actionError && (
            <p role="alert" className="mt-4 text-sm text-destructive">
              {actionError}
            </p>
          )}
        </div>
        <ReportEditorDialogs />
        {lubricantSaleEditor.open && <LubricantSaleSheet />}
      </form>
      <ReportEditorFooter />
    </div>
  );
}

function ReportNotices() {
  const { report, canEdit, editingSubmitted, readingsLocked, hasChanges } = useReportEditor();

  return (
    <>
      {report.status === 'revoked' && (
        <div className="mt-4 rounded-md bg-status-error/10 p-4">
          <p className="font-medium text-status-error">This report was revoked</p>
          <p className="mt-1 text-sm text-text-secondary">{report.revocationReason}</p>
          <p className="mt-1 text-xs text-text-tertiary">
            Deleted by {report.revokedByName}{' '}
            {report.revokedAt ? `· ${new Date(report.revokedAt).toLocaleString()}` : ''}
          </p>
        </div>
      )}
      {!canEdit && report.status === 'draft' && (
        <div className="mt-4 flex gap-2 rounded-md bg-status-warning/10 p-3 text-sm text-text-secondary">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-status-warning" />
          This draft is being prepared by {report.creatorName}. Only its creator or an administrator
          can edit it.
        </div>
      )}
      {editingSubmitted && (
        <div className="mt-4 flex gap-2 rounded-md bg-muted p-3 text-sm text-text-secondary">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-text-secondary" />
          <span>
            You are editing a submitted report. Changes are kept until you select Save changes
            {hasChanges ? ' — you have unsaved changes.' : '.'}
            {readingsLocked &&
              ' Pump readings are locked because newer reports depend on them; income, expenses, lubricants and remarks can still be edited.'}
          </span>
        </div>
      )}
      {report.stale && (
        <div className="mt-4 flex gap-2 rounded-md bg-status-warning/10 p-3 text-sm text-text-secondary">
          <CircleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-status-warning" />
          Fuel prices changed during this report period. You may keep editing while coordinating with an administrator, but this draft must be deleted and recreated before submission.
        </div>
      )}
      {report.legacy && (
        <div className="mt-4 rounded-md bg-muted p-3 text-sm text-text-secondary">
          This legacy report has no disposal entries and is available for historical reference only.
        </div>
      )}
    </>
  );
}
