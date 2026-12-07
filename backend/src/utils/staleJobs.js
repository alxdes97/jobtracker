/**
 * Jobs whose interviews have had no event or change, for AutoKey's follow-up notice.
 * The first notice comes after 1 quiet day, the second 3 days after the first, and every
 * later one a week after the one before. Any interview change starts the count over.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
export const FIRST_NOTICE_DAYS = 1;
export const SECOND_NOTICE_DAYS = 3;
export const LATER_NOTICE_DAYS = 7;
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

/** The newest interview change on a job that still needs follow-up, or null. */
export function jobLastActivity(job) {
  if (job.archived || FINISHED_STATUSES.has(job.status)) return null;
  const times = (job.interviews || []).map(interviewLastModified).filter((value) => value !== null);
  return times.length ? Math.max(...times) : null;
}

/** Notices already sent about this quiet spell. A notice about an older change does not count. */
export function noticesSent(notice, activity) {
  if (!notice || time(notice.activityAt) !== activity) return 0;
  return Number(notice.count) || 0;
}

/** Days to wait before the next notice, counted from the last change or the last notice. */
export function nextNoticeGapDays(sent) {
  if (sent <= 0) return FIRST_NOTICE_DAYS;
  if (sent === 1) return SECOND_NOTICE_DAYS;
  return LATER_NOTICE_DAYS;
}

/**
 * Every job quiet for at least a day, each marked `due` when AutoKey should show it now.
 * `notices` maps a job id to its StaleJobNotice.
 */
export function staleJobs(jobs, now, notices = new Map()) {
  const nowMs = now.getTime();
  const found = [];
  for (const job of jobs) {
    const activity = jobLastActivity(job);
    if (activity === null) continue;
    const quietMs = nowMs - activity;
    if (quietMs < FIRST_NOTICE_DAYS * DAY_MS) continue;
    const notice = notices.get(String(job._id));
    const sent = noticesSent(notice, activity);
    const from = sent ? time(notice.lastNotifiedAt) : activity;
    const due = nowMs - from >= nextNoticeGapDays(sent) * DAY_MS;
    found.push({
      jobId: String(job._id),
      jobTitle: job.title || '',
      companyName: job.companyName || '',
      status: job.status,
      lastModifiedAt: new Date(activity).toISOString(),
      daysSince: Math.floor(quietMs / DAY_MS),
      noticesSent: sent,
      due,
    });
  }
  return found.sort((a, b) => b.daysSince - a.daysSince);
}
