/** Jobs whose interviews have not changed for a while, for AutoKey's follow-up reminder. */
export const STALE_AFTER_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
const FINISHED_STATUSES = new Set(['Closed', 'Offer Accepted']);
const CHILD_LISTS = ['events', 'conversation', 'feedback', 'attachments', 'practiceSessions'];

function time(value) {
  if (!value) return null;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * When an interview last changed. Interviews saved before `updatedAt` existed
 * fall back to their newest note, event or file, then to the meeting time.
 */
export function interviewLastModified(interview) {
  const times = [time(interview.updatedAt)];
  for (const list of CHILD_LISTS) {
    for (const item of interview[list] || []) times.push(time(item.createdAt));
  }
  const known = times.filter((value) => value !== null);
  if (known.length) return Math.max(...known);
  return time(interview.startsAt) ?? time(interview.date);
}

export function staleJobs(jobs, now, days = STALE_AFTER_DAYS) {
  const nowMs = now.getTime();
  const found = [];
  for (const job of jobs) {
    if (job.archived || FINISHED_STATUSES.has(job.status)) continue;
    const times = (job.interviews || []).map(interviewLastModified).filter((value) => value !== null);
    if (!times.length) continue;
    const last = Math.max(...times);
    const daysSince = Math.floor((nowMs - last) / DAY_MS);
    if (daysSince < days) continue;
    found.push({
      jobId: String(job._id),
      jobTitle: job.title || '',
      companyName: job.companyName || '',
      status: job.status,
      lastModifiedAt: new Date(last).toISOString(),
      daysSince,
    });
  }
  return found.sort((a, b) => b.daysSince - a.daysSince);
}
