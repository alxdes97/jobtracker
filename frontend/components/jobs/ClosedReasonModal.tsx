'use client';

import { useEffect, useState } from 'react';
import { Modal } from '@/components/Modal';

interface ClosedReasonModalProps {
  open: boolean;
  /** Shown in the title so the person knows which job is closing. */
  jobLabel?: string;
  initialReason?: string;
  title?: string;
  submitLabel?: string;
  onCancel: () => void;
  onSubmit: (reason: string) => Promise<void>;
}

/** Asks why a job was closed. A job cannot move to Closed without a reason. */
export function ClosedReasonModal({
  open,
  jobLabel = '',
  initialReason = '',
  title,
  submitLabel = 'Close job',
  onCancel,
  onSubmit,
}: ClosedReasonModalProps) {
  const [reason, setReason] = useState(initialReason);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setReason(initialReason);
    setError('');
    setSaving(false);
  }, [open, initialReason]);

  async function save(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = reason.trim();
    if (!trimmed) {
      setError('Enter the reason this job was closed.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await onSubmit(trimmed);
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Could not save the reason');
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      title={title ?? (jobLabel ? `Close ${jobLabel}` : 'Close job')}
      onClose={onCancel}
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" form="closed-reason-form" className="btn-primary" disabled={saving || !reason.trim()}>
            {saving ? 'Saving…' : submitLabel}
          </button>
        </>
      }
    >
      <form id="closed-reason-form" onSubmit={save} className="space-y-2">
        <label className="label" htmlFor="closed-reason">
          Reason for closing
        </label>
        <textarea
          id="closed-reason"
          className="input min-h-[96px]"
          placeholder="For example: rejected after the final round, position filled, I withdrew"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          autoFocus
          required
        />
        {error ? <p className="text-sm text-red-600">{error}</p> : null}
      </form>
    </Modal>
  );
}
