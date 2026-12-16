'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Modal } from '@/components/Modal';
import { downloadJobsArchive } from '@/lib/api';
import { formatDate } from '@/lib/format';
import type { Job } from '@/lib/types';

interface DownloadJobsModalProps {
  open: boolean;
  jobs: Job[];
  onClose: () => void;
}

function ordinal(index: number) {
  const n = index + 1;
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

interface InterviewChoice {
  key: string;
  jobId: string;
  interviewId?: string;
  label: string;
  detail: string;
}

function choicesFor(job: Job): InterviewChoice[] {
  const interviews = job.interviews ?? [];
  if (interviews.length === 0) {
    return [
      {
        key: job._id,
        jobId: job._id,
        label: 'Job description',
        detail: 'No interviews yet',
      },
    ];
  }
  return interviews.map((interview, index) => ({
    key: `${job._id}:${interview._id}`,
    jobId: job._id,
    interviewId: interview._id,
    label: `${ordinal(index)} Interview`,
    detail: [interview.type, interview.date ? formatDate(interview.date) : ''].filter(Boolean).join(' · '),
  }));
}

function CheckBox({
  checked,
  indeterminate = false,
  label,
  onChange,
}: {
  checked: boolean;
  indeterminate?: boolean;
  label: string;
  onChange: (checked: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);

  return (
    <input
      ref={ref}
      type="checkbox"
      className="mt-0.5"
      checked={checked}
      aria-label={label}
      onChange={(event) => onChange(event.target.checked)}
    />
  );
}

export function DownloadJobsModal({ open, jobs, onClose }: DownloadJobsModalProps) {
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const groups = useMemo(
    () => jobs.map((job) => ({ job, choices: choicesFor(job) })),
    [jobs],
  );
  const allKeys = useMemo(() => groups.flatMap((group) => group.choices.map((choice) => choice.key)), [groups]);

  useEffect(() => {
    if (!open) return;
    setSelected([]);
    setError('');
    setBusy(false);
  }, [open]);

  function toggle(key: string, on: boolean) {
    setSelected((current) => (on ? [...new Set([...current, key])] : current.filter((item) => item !== key)));
  }

  function toggleJob(keys: string[], on: boolean) {
    setSelected((current) => {
      const rest = current.filter((item) => !keys.includes(item));
      return on ? [...rest, ...keys] : rest;
    });
  }

  async function download() {
    const chosen = groups.flatMap((group) => group.choices).filter((choice) => selected.includes(choice.key));
    if (!chosen.length) return;
    setBusy(true);
    setError('');
    try {
      await downloadJobsArchive(
        chosen.map((choice) => ({ jobId: choice.jobId, interviewId: choice.interviewId })),
      );
      onClose();
    } catch (downloadError) {
      setError(downloadError instanceof Error ? downloadError.message : 'Could not download that file');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title="Download interviews"
      onClose={onClose}
      width="lg"
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="btn-primary" onClick={() => void download()} disabled={busy || selected.length === 0}>
            {busy ? 'Preparing…' : `Download${selected.length ? ` (${selected.length})` : ''}`}
          </button>
        </>
      }
    >
      <p className="mb-3 text-sm text-slate-600">
        Choose the interviews to include. Each selected job’s description is saved with those conversations.
      </p>

      {error ? (
        <p className="mb-3 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>
      ) : null}

      {allKeys.length === 0 ? (
        <p className="py-6 text-center text-sm text-slate-500">No jobs to download.</p>
      ) : (
        <div className="space-y-3">
          <label className="flex items-center gap-2 text-sm font-medium text-slate-800">
            <CheckBox
              checked={selected.length === allKeys.length}
              indeterminate={selected.length > 0 && selected.length < allKeys.length}
              label="Select all"
              onChange={(on) => setSelected(on ? allKeys : [])}
            />
            Select all
          </label>

          {groups.map(({ job, choices }) => {
            const keys = choices.map((choice) => choice.key);
            const picked = keys.filter((key) => selected.includes(key)).length;
            return (
              <section key={job._id} className="rounded-md border border-slate-200">
                <label className="flex items-start gap-2 border-b border-slate-100 px-3 py-2">
                  <CheckBox
                    checked={picked === keys.length}
                    indeterminate={picked > 0 && picked < keys.length}
                    label={`Select ${job.title}`}
                    onChange={(on) => toggleJob(keys, on)}
                  />
                  <span>
                    <span className="block text-sm font-medium text-slate-800">{job.title}</span>
                    <span className="block text-xs text-slate-500">{job.companyName}</span>
                  </span>
                </label>
                <ul className="space-y-1 px-3 py-2">
                  {choices.map((choice) => (
                    <li key={choice.key}>
                      <label className="flex items-start gap-2 pl-6 text-sm text-slate-700">
                        <CheckBox
                          checked={selected.includes(choice.key)}
                          label={`${job.title} ${choice.label}`}
                          onChange={(on) => toggle(choice.key, on)}
                        />
                        <span>
                          {choice.label}
                          {choice.detail ? <span className="text-slate-500"> · {choice.detail}</span> : null}
                        </span>
                      </label>
                    </li>
                  ))}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </Modal>
  );
}
