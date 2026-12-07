'use client';

import { useEffect, useMemo, useState } from 'react';
import { Modal } from '@/components/Modal';
import { api } from '@/lib/api';
import { statusLabel } from '@/lib/format';
import { profileNameOf } from '@/lib/resumeProfile';
import { JOB_STATUSES, type Job, type JobStatus, type ResumeFile } from '@/lib/types';

interface AddJobModalProps {
  open: boolean;
  onClose: () => void;
  onCreated: (job: Job) => void;
  defaultStatus?: JobStatus;
}

const emptyForm = {
  title: '',
  url: '',
  companyName: '',
  location: '',
  description: '',
  salaryMin: '',
  salaryMax: '',
  deadline: '',
};

export function AddJobModal({ open, onClose, onCreated, defaultStatus = 'Bookmarked' }: AddJobModalProps) {
  const [form, setForm] = useState(emptyForm);
  const [status, setStatus] = useState<JobStatus>(defaultStatus);
  const [closedReason, setClosedReason] = useState('');
  const [resumes, setResumes] = useState<ResumeFile[]>([]);
  const [profile, setProfile] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const profiles = useMemo(
    () => [...new Set(resumes.map(profileNameOf).filter(Boolean))].sort((a, b) => a.localeCompare(b)),
    [resumes],
  );

  // The modal stays mounted between openings, so the column the user clicked
  // "+" on only reaches the form if we resync each time it opens.
  useEffect(() => {
    if (!open) return;
    setForm(emptyForm);
    setStatus(defaultStatus);
    setClosedReason('');
    setError('');
    const saved = window.localStorage.getItem('job-tracker-profile') || '';
    api
      .listResumes()
      .then((response) => {
        setResumes(response.resumes);
        const names = new Set(response.resumes.map(profileNameOf));
        setProfile(names.has(saved) ? saved : '');
      })
      .catch(() => {
        setResumes([]);
        setProfile('');
      });
  }, [open, defaultStatus]);

  function update(field: keyof typeof emptyForm, value: string) {
    setForm((current) => ({ ...current, [field]: value }));
  }

  function close() {
    onClose();
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError('');
    if (status === 'Closed' && !closedReason.trim()) {
      setError('Enter the reason this job was closed.');
      return;
    }
    setSaving(true);
    try {
      const response = await api.createJob({
        ...form,
        status,
        ...(status === 'Closed' ? { closedReason: closedReason.trim() } : {}),
        salaryMin: form.salaryMin ? Number(form.salaryMin) : null,
        salaryMax: form.salaryMax ? Number(form.salaryMax) : null,
        deadline: form.deadline || null,
      } as Partial<Job>);
      let job = response.job;
      const resume = profile ? resumes.find((item) => profileNameOf(item) === profile) : undefined;
      if (resume) {
        job = (await api.linkLibraryResume(job._id, resume._id)).job;
      }
      onCreated(job);
      close();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Could not save job');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      open={open}
      title="Add a New Job Post"
      onClose={close}
      width="lg"
      footer={
        <>
          <button type="button" className="btn-secondary" onClick={close}>
            Cancel
          </button>
          <button type="submit" form="add-job-form" className="btn-primary" disabled={saving}>
            {saving ? 'Saving…' : 'Save Job'}
          </button>
        </>
      }
    >
      <form id="add-job-form" onSubmit={handleSubmit} className="space-y-4">
        <div className="rounded-md bg-brand-50 px-4 py-3 text-center text-sm text-brand-800">
          Paste a posting URL and the job stays linked to the original listing.
        </div>

        <div>
          <label className="label" htmlFor="job-title">
            Job Title
          </label>
          <input
            id="job-title"
            className="input"
            placeholder="Job Title"
            value={form.title}
            onChange={(event) => update('title', event.target.value)}
            required
          />
        </div>

        <div>
          <label className="label" htmlFor="job-url">
            URL for Original Posting
          </label>
          <input
            id="job-url"
            className="input"
            placeholder="https://"
            value={form.url}
            onChange={(event) => update('url', event.target.value)}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="label" htmlFor="job-company">
              Company Name
            </label>
            <input
              id="job-company"
              className="input"
              placeholder="Company Name"
              value={form.companyName}
              onChange={(event) => update('companyName', event.target.value)}
              required
            />
          </div>
          <div>
            <label className="label" htmlFor="job-location">
              Location
            </label>
            <input
              id="job-location"
              className="input"
              placeholder="Location"
              value={form.location}
              onChange={(event) => update('location', event.target.value)}
            />
          </div>
        </div>

        <div>
          <label className="label" htmlFor="job-profile">
            Profile used
          </label>
          <select
            id="job-profile"
            className="input"
            value={profile}
            onChange={(event) => setProfile(event.target.value)}
          >
            <option value="">Select a profile</option>
            {profiles.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </div>

        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="label" htmlFor="job-status">
              Status
            </label>
            <select
              id="job-status"
              className="input"
              value={status}
              onChange={(event) => setStatus(event.target.value as JobStatus)}
            >
              {JOB_STATUSES.map((option) => (
                <option key={option} value={option}>
                  {statusLabel(option)}
                </option>
              ))}
            </select>
          </div>
          {status === 'Closed' ? (
            <div className="sm:col-span-3">
              <label className="label" htmlFor="job-closed-reason">
                Reason for closing
              </label>
              <textarea
                id="job-closed-reason"
                className="input min-h-[72px]"
                placeholder="For example: rejected after the final round, position filled, I withdrew"
                value={closedReason}
                onChange={(event) => setClosedReason(event.target.value)}
                required
              />
            </div>
          ) : null}
          <div>
            <label className="label" htmlFor="job-salary-min">
              Min Salary
            </label>
            <input
              id="job-salary-min"
              type="number"
              min="0"
              className="input"
              value={form.salaryMin}
              onChange={(event) => update('salaryMin', event.target.value)}
            />
          </div>
          <div>
            <label className="label" htmlFor="job-salary-max">
              Max Salary
            </label>
            <input
              id="job-salary-max"
              type="number"
              min="0"
              className="input"
              value={form.salaryMax}
              onChange={(event) => update('salaryMax', event.target.value)}
            />
          </div>
        </div>

        <div>
          <label className="label" htmlFor="job-deadline">
            Deadline
          </label>
          <input
            id="job-deadline"
            type="date"
            className="input"
            value={form.deadline}
            onChange={(event) => update('deadline', event.target.value)}
          />
        </div>

        <div>
          <label className="label" htmlFor="job-description">
            Job Description
          </label>
          <textarea
            id="job-description"
            className="input min-h-[180px]"
            placeholder="Paste the job description to pull out keywords"
            value={form.description}
            onChange={(event) => update('description', event.target.value)}
          />
        </div>

        {error ? <p className="text-sm text-red-600">{error}</p> : null}
      </form>
    </Modal>
  );
}
