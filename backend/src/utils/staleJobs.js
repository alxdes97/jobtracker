/**
 * Jobs whose interviews have had no event or change, for AutoKey's follow-up notice.
 * The first notice comes after 1 quiet day, the second 3 days after the first, and every
 * later one a week after the one before. Any interview change starts the count over.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
export const FIRST_NOTICE_DAYS = 1;
export const SECOND_NOTICE_DAYS = 3;
export const LATER_NOTICE_DAYS = 7;
export const RECENT_EVENT_LIMIT = 3;
const FINISHED_STATUSES = new Set(['Closed', 'Offer Accepted']);
const CHILD_LISTS = ['events', 'conversation', 'feedback', 'aiFeedback', 'attachments', 'practiceSessions'];

function time(value) {
  if (!value) return null;
  const parsed = new Date(value).getTime();
  return Number.isNaN(parsed) ? null : parsed;
}

function ordinalSuffix(step) {
  const number = Number.isInteger(step) && step > 0 ? step : 1;
  const mod100 = number % 100;
  if (mod100 < 11 || mod100 > 13) {
    const last = number % 10;
    if (last === 1) return 'st';
    if (last === 2) return 'nd';
    if (last === 3) return 'rd';
  }
  return 'th';
}

export function eventStepLabel(step) {
  const number = Number.isInteger(step) && step > 0 ? step : 1;
  return `${number}${ordinalSuffix(number)} event`;
}

/** Up to the three most recent timed interview events, labeled 1st/2nd/3rd in time order. */
export function jobRecentEvents(job, limit = RECENT_EVENT_LIMIT) {
  const items = [];
  for (const interview of job.interviews || []) {
    for (const event of interview.events || []) {
      const at = time(event.createdAt);
      if (at === null) continue;
      items.push({
        text: String(event.text || '').trim(),
        createdAt: new Date(at).toISOString(),
        at,
      });
    }
  }
  items.sort((a, b) => a.at - b.at);
  const recent = items.slice(-Math.max(0, limit));
  return recent.map((item, index) => ({
    step: index + 1,
    label: eventStepLabel(index + 1),
    text: item.text,
    createdAt: item.createdAt,
  }));
}

/** Latest interview meeting datetime on the job, or null. */
export function lastInterviewAt(job) {
  let latest = null;
  for (const interview of job.interviews || []) {
    const at = time(interview.startsAt) ?? time(interview.date);
    if (at !== null && (latest === null || at > latest)) latest = at;
  }
  return latest;
}

export function interviewEventCount(job) {
  let count = 0;
  for (const interview of job.interviews || []) {
    count += (interview.events || []).length;
  }
  return count;
}

/**
 * Quiet days before Pending: 1st event → 1 day, 2nd → 3 days, 3rd+ → 1 week.
 * Jobs with no timed events use the 1-day gap.
 */
export function pendingQuietGapDays(job) {
  const count = interviewEventCount(job);
  if (count >= 3) return LATER_NOTICE_DAYS;
  if (count === 2) return SECOND_NOTICE_DAYS;
  return FIRST_NOTICE_DAYS;
}

/**
 * Newest timed interview event, then other interview timestamps, then Pending history / dateSaved.
 */
export function jobLastEventAt(job) {
  let latest = null;
  for (const interview of job.interviews || []) {
    for (const event of interview.events || []) {
      const at = time(event.createdAt);
      if (at !== null && (latest === null || at > latest)) latest = at;
    }
  }
  if (latest !== null) return latest;
  for (const interview of job.interviews || []) {
    for (const value of [interview.updatedAt, interview.startsAt, interview.date]) {
      const at = time(value);
      if (at !== null && (latest === null || at > latest)) latest = at;
    }
  }
  if (latest !== null) return latest;
  for (const entry of job.statusHistory || []) {
    if (entry.status !== 'Pending') continue;
    const at = time(entry.changedAt);
    if (at !== null && (latest === null || at > latest)) latest = at;
  }
  return latest ?? time(job.dateSaved);
}

export function daysSinceLastEvent(job, now = new Date()) {
  const last = jobLastEventAt(job);
  if (last === null) return null;
  return Math.max(0, Math.floor((now.getTime() - last) / DAY_MS));
}

export function hasUpcomingInterview(job, now = new Date()) {
  const nowMs = now.getTime();
  return (job.interviews || []).some((interview) => {
    const start = time(interview.startsAt) ?? time(interview.date);
    return start !== null && start > nowMs;
  });
}

/**
 * No upcoming meeting and last event is old enough for this job's event count.
 * Interviewing jobs with every meeting removed are Pending immediately.
 */
export function isQuietEnoughForPending(job, now = new Date()) {
  if (hasUpcomingInterview(job, now)) return false;
  if (!(job.interviews || []).length) {
    return job.status === 'Interviewing' || job.status === 'Pending';
  }
  const days = daysSinceLastEvent(job, now);
  if (days === null) return false;
  return days >= pendingQuietGapDays(job);
}

/** Upcoming meetings, or still inside the quiet window, belong in Interviewing. */
export function shouldBeInterviewing(job, now = new Date()) {
  if (hasUpcomingInterview(job, now)) return true;
  if (!(job.interviews || []).length) return false;
  return !isQuietEnoughForPending(job, now);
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
    const interviewAt = lastInterviewAt(job);
    found.push({
      jobId: String(job._id),
      jobTitle: job.title || '',
      companyName: job.companyName || '',
      status: job.status,
      lastModifiedAt: new Date(activity).toISOString(),
      daysSince: Math.floor(quietMs / DAY_MS),
      events: jobRecentEvents(job),
      lastInterviewAt: interviewAt === null ? null : new Date(interviewAt).toISOString(),
      daysSinceInterview:
        interviewAt === null ? null : Math.max(0, Math.floor((nowMs - interviewAt) / DAY_MS)),
      noticesSent: sent,
      due,
    });
  }
  return found.sort((a, b) => b.daysSince - a.daysSince);
}
