'use client';

import { CheckCircle2, FileCog, LoaderCircle, MoreVertical, Pencil, Save, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Button } from '~/components/ui/button';
import { ConfirmationDialog } from '~/components/ui/confirmation-dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu';
import { Input } from '~/components/ui/input';
import { Sheet } from '~/components/ui/sheet';
import { useMediaQuery } from '~/hooks/useMediaQuery';
import { formatBusinessDate, formatShiftTime } from '../create-report-sheet';
import { SummaryCard } from './report-details';
import { useReportEditor } from './report-editor-context';

const desktopMediaQuery = '(min-width: 75rem)';

function deleteDisabledReason(report: {
  status: string;
  legacy: boolean;
  disposals?: { successorBatchId?: string | null } | null;
}): string | undefined {
  if (report.status === 'revoked') return 'This report is already revoked.';
  if (report.legacy) return 'Legacy reports cannot be deleted.';
  if (report.disposals?.successorBatchId) return 'A later report depends on these readings.';
  return undefined;
}

export function ReportActionsMenu() {
  const {
    report,
    editingSubmitted,
    canDelete,
    administrator,
    reportOwner,
    isEditing,
    pending,
    reportActions,
    deleteConfirmation,
    startEditing,
  } = useReportEditor();
  const desktop = useMediaQuery(desktopMediaQuery);

  const showEdit = editingSubmitted && !isEditing;
  const showDelete = administrator || reportOwner;
  if (!showEdit && !showDelete) return null;

  const deleteReason = deleteDisabledReason(report);
  const onDelete = () => {
    reportActions.onClose();
    deleteConfirmation.onOpen();
  };

  if (desktop) {
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Report actions"
            title="Report actions"
            disabled={pending}
          >
            <MoreVertical aria-hidden="true" className="size-5" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {showEdit && (
            <DropdownMenuItem onSelect={() => startEditing()}>
              <Pencil aria-hidden="true" /> Edit report
            </DropdownMenuItem>
          )}
          {showDelete && (
            <DropdownMenuItem
              variant="destructive"
              disabled={!canDelete}
              title={deleteReason}
              onSelect={onDelete}
            >
              <Trash2 aria-hidden="true" /> Delete report
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  return (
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
  );
}

function FooterBar({ children }: { children: ReactNode }) {
  return (
    <footer className="sticky bottom-0 z-20 w-full shrink-0 bg-background shadow-[0_-6px_16px_rgba(16,16,16,0.08)]">
      <div className="mx-auto w-full px-5 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:max-w-4xl md:px-6 wide:max-w-7xl wide:text-sm">
        <div className="flex flex-wrap gap-3 wide:max-w-2xl">{children}</div>
      </div>
    </footer>
  );
}

export function ReportEditorFooter() {
  const {
    editableDraft,
    report,
    pending,
    isValid,
    saveReportPending,
    submitConfirmation,
    editingSubmittedActive,
    hasChanges,
    saveChanges,
    discardChanges,
    saveChangesPending,
  } = useReportEditor();

  if (editingSubmittedActive) {
    return (
      <FooterBar>
        <Button
          type="button"
          size="lg"
          variant="outline"
          className="flex-1 rounded-md"
          disabled={pending || !hasChanges}
          onClick={discardChanges}
        >
          <Undo2 aria-hidden="true" />
          Discard
        </Button>
        <Button
          type="button"
          size="lg"
          className="flex-1 rounded-md shadow-[0_4px_14px_rgba(16,16,16,0.14)]"
          disabled={pending || !hasChanges}
          onClick={() => void saveChanges()}
        >
          {saveChangesPending ? (
            <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />
          ) : (
            <Save aria-hidden="true" />
          )}
          Save changes
        </Button>
        <span role="status" aria-live="polite" className="sr-only">
          {saveChangesPending ? 'Saving report changes' : ''}
        </span>
      </FooterBar>
    );
  }

  if (!editableDraft) return null;

  return (
    <FooterBar>
      <Button
        type="button"
        size="lg"
        className="flex-1 rounded-md shadow-[0_4px_14px_rgba(16,16,16,0.14)]"
        disabled={pending || !isValid || report.stale}
        onClick={submitConfirmation.onOpen}
      >
        {saveReportPending ? (
          <LoaderCircle aria-hidden="true" className="size-4 motion-safe:animate-spin" />
        ) : (
          <CheckCircle2 aria-hidden="true" />
        )}
        Review and submit
      </Button>
      <span role="status" aria-live="polite" className="sr-only">
        {saveReportPending ? 'Saving draft' : ''}
      </span>
    </FooterBar>
  );
}

export function ReportEditorDialogs() {
  const {
    preview,
    report,
    editingSubmitted,
    canDelete,
    administrator,
    reportOwner,
    isEditing,
    reportActions,
    submitConfirmation,
    deleteConfirmation,
    submitReportPending,
    deleteReportPending,
    startEditing,
    submit,
    remove,
    deleteReason,
    setDeleteReason,
  } = useReportEditor();
  const [lubricantsVerified, setLubricantsVerified] = useState(false);
  const showEdit = editingSubmitted && !isEditing;
  const showDelete = administrator || reportOwner;
  const deleteBlockedReason = deleteDisabledReason(report);

  useEffect(() => {
    if (!submitConfirmation.open) setLubricantsVerified(false);
  }, [submitConfirmation.open]);

  const canSubmit =
    preview.disposalsComplete &&
    preview.hasAssignees &&
    (preview.hasLubricantSales || lubricantsVerified);

  return (
    <>
      <Sheet
        open={reportActions.open}
        title="Report actions"
        icon={FileCog}
        description={`${report.shiftName} · ${formatBusinessDate(report.businessDate)} · ${formatShiftTime(report.interval)}`}
        manageFocus
        onClose={reportActions.onClose}
      >
        <div className="flex flex-col gap-2 px-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          {showEdit && (
            <Button
              type="button"
              variant="outline"
              className="w-full"
              onClick={() => startEditing()}
            >
              <Pencil aria-hidden="true" />
              Edit report
            </Button>
          )}
          {showDelete && (
            <Button
              type="button"
              variant="destructive"
              className="w-full"
              disabled={!canDelete || deleteReportPending}
              title={deleteBlockedReason}
              onClick={() => {
                reportActions.onClose();
                deleteConfirmation.onOpen();
              }}
            >
              <Trash2 aria-hidden="true" />
              Delete report
            </Button>
          )}
        </div>
      </Sheet>
      <ConfirmationDialog
        open={submitConfirmation.open}
        title="Submit report summary?"
        description={`${report.shiftName} · ${formatBusinessDate(report.businessDate)} · ${formatShiftTime(report.interval)}`}
        icon={CheckCircle2}
        confirmText="Submit report"
        disabled={!canSubmit}
        loading={submitReportPending}
        onClose={submitConfirmation.onClose}
        onConfirm={() => void submit()}
      >
        <SummaryCard compact />
        {!preview.disposalsComplete && (
          <p className="mt-3 text-sm text-destructive">
            Complete every disposal reading before submitting.
          </p>
        )}
        {!preview.hasAssignees && (
          <p className="mt-3 text-sm text-destructive">
            Assign at least one employee before submitting.
          </p>
        )}
        {!preview.hasLubricantSales && (
          <label className="mt-3 flex items-start gap-2 text-sm text-text-heading">
            <input
              type="checkbox"
              className="mt-0.5 size-4"
              checked={lubricantsVerified}
              onChange={(event) => setLubricantsVerified(event.target.checked)}
            />
            <span>Confirm there were no lubricant sales this shift.</span>
          </label>
        )}
      </ConfirmationDialog>
      <ConfirmationDialog
        open={deleteConfirmation.open}
        title="Delete report?"
        description="Marks the report revoked and rolls back pump readings and lubricant stock."
        icon={Trash2}
        variant="danger"
        confirmText="Delete report"
        disabled={deleteReason.trim().length < 3}
        loading={deleteReportPending}
        onClose={deleteConfirmation.onClose}
        onConfirm={() => void remove()}
      >
        <label className="flex flex-col gap-1.5">
          <span className="text-sm font-medium">Reason</span>
          <Input
            value={deleteReason}
            maxLength={240}
            placeholder="Why is this report being deleted?"
            onChange={(event) => setDeleteReason(event.target.value)}
          />
        </label>
      </ConfirmationDialog>
    </>
  );
}
