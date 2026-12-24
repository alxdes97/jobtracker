import path from 'node:path';
import { Job } from '../models/Job.js';
import { Company } from '../models/Company.js';
import { Contact } from '../models/Contact.js';
import { Resume } from '../models/Resume.js';
import { ApiError, asyncHandler } from '../utils/apiError.js';
import { GUIDANCE_CHECKLIST, INTERVIEW_FORMATS, INTERVIEW_TYPES, JOB_STATUSES } from '../constants.js';
import { extractKeywords } from '../utils/keywords.js';
import { toCsv } from '../utils/csv.js';
import { archiveFilename, buildJobArchive } from '../utils/jobArchive.js';
import {
  daysSinceLastEvent,
  isQuietEnoughForPending,
  shouldBeInterviewing,
} from '../utils/staleJobs.js';
import {
  createUpload,
  displayName,
  extensionOf,
  jobAttachmentPrefix,
  removeStoredFile,
  saveUploadedFile,
  sendStoredFile,
} from '../utils/uploads.js';

const ATTACHMENT_TYPES = new Map([
  ['.pdf', 'application/pdf'],
  ['.doc', 'application/msword'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.txt', 'text/plain'],
]);

export const interviewAttachmentUpload = createUpload(
  ATTACHMENT_TYPES,
  'Upload a PDF, Word document, image, or text file',
);

const EDITABLE_FIELDS = [
  'title',
  'companyName',
  'location',
  'url',
  'description',
  'salaryMin',
  'salaryMax',
  'salaryCurrency',
  'excitement',
  'dateSaved',
  'dateApplied',
  'deadline',
  'followUp',
  'notes',
  'archived',
  'closedReason',
];

const CLOSED_REASON_LIMIT = 2000;
const AUTO_CLOSED_REASON = 'All meetings were removed from the calendar';
const AUTO_PENDING_REASON = 'Quiet since the last interview event';

/** The reason a job is being closed. A job cannot move to Closed without one. */
function requireClosedReason(value) {
  const reason = String(value ?? '').trim();
  if (!reason) throw ApiError.badRequest('Enter the reason this job was closed');
  if (reason.length > CLOSED_REASON_LIMIT) throw ApiError.badRequest('The closed reason is too long');
  return reason;
}

const DATE_FIELDS = new Set(['dateSaved', 'dateApplied', 'deadline', 'followUp']);
const NUMBER_FIELDS = new Set(['salaryMin', 'salaryMax', 'excitement']);

/** `<input type="date">` sends YYYY-MM-DD. Parse that as a local calendar day. */
function parseCalendarDate(value, field) {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day);
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw ApiError.badRequest(`${field} is not a valid date`);
  return date;
}

function coerce(field, value) {
  if (value === '' || value === null) return DATE_FIELDS.has(field) || NUMBER_FIELDS.has(field) ? null : '';
  if (DATE_FIELDS.has(field)) {
    return parseCalendarDate(value, field);
  }
  if (NUMBER_FIELDS.has(field)) {
    const num = Number(value);
    if (Number.isNaN(num)) throw ApiError.badRequest(`${field} must be a number`);
    return num;
  }
  return value;
}

function pickEditable(body) {
  const update = {};
  for (const field of EDITABLE_FIELDS) {
    if (field in body) update[field] = coerce(field, body[field]);
  }
  return update;
}

/** Keeps the Companies tab in sync when a job names a company we have not seen. */
async function linkCompany(userId, companyName) {
  const name = String(companyName || '').trim();
  if (!name) return null;
  const company = await Company.findOneAndUpdate(
    { user: userId, name },
    { $setOnInsert: { user: userId, name } },
    { new: true, upsert: true },
  );
  return company._id;
}

function guidanceFor(status) {
  return (GUIDANCE_CHECKLIST[status] || []).map((label) => ({ label, stage: status, done: false }));
}

const BEFORE_INTERVIEWING = new Set(['Bookmarked', 'Applying', 'Applied', 'Pending']);

/** The first interviews follow the usual hiring order. Later ones stay Other until the user picks a type. */
const INTERVIEW_KINDS = ['Recruiter', 'Hiring Manager', 'Technical', 'Final'];

function interviewKind(index) {
  return INTERVIEW_KINDS[index] || 'Other';
}

/** Fill in kinds for interviews that were booked from the calendar and never given a type. */
function applyInterviewKinds(job) {
  const interviews = job.interviews || [];
  const untouched = interviews.every((interview) => !interview.type || interview.type === 'Other');
  if (!untouched) return false;
  let changed = false;
  interviews.forEach((interview, index) => {
    const kind = interviewKind(index);
    if (interview.type !== kind) {
      interview.type = kind;
      changed = true;
    }
  });
  return changed;
}

function canAutoMoveInterviewPipeline(job) {
  return (
    !job.archived &&
    (job.status === 'Interviewing' || BEFORE_INTERVIEWING.has(job.status))
  );
}

/** Move into Interviewing when meetings are upcoming or the quiet Pending gap is not met yet. */
async function advanceToInterviewing(job) {
  if (!canAutoMoveInterviewPipeline(job) || job.status === 'Interviewing') return false;
  if (!shouldBeInterviewing(job)) return false;
  const previousStatus = job.status;
  const last = await Job.findOne({ user: job.user, status: 'Interviewing', _id: { $ne: job._id } })
    .sort({ order: -1 })
    .select('order');
  job.status = 'Interviewing';
  job.order = (last?.order ?? -1) + 1;
  job.statusHistory.push({ status: 'Interviewing', changedAt: new Date() });
  if (!job.checklist.some((item) => item.stage === 'Interviewing')) {
    job.checklist.push(...guidanceFor('Interviewing'));
  }
  await job.save();
  await renumberColumn(job.user, previousStatus);
  return true;
}

/** Park in Pending once the event-count quiet gap has passed and nothing is upcoming. */
async function parkIfQuietPending(job) {
  if (!canAutoMoveInterviewPipeline(job) || job.status === 'Pending') return false;
  if (!isQuietEnoughForPending(job)) return false;
  const previousStatus = job.status;
  const last = await Job.findOne({ user: job.user, status: 'Pending', _id: { $ne: job._id } })
    .sort({ order: -1 })
    .select('order');
  job.status = 'Pending';
  job.order = (last?.order ?? -1) + 1;
  job.closedReason = '';
  job.statusHistory.push({ status: 'Pending', changedAt: new Date(), reason: AUTO_PENDING_REASON });
  if (!job.checklist.some((item) => item.stage === 'Pending')) {
    job.checklist.push(...guidanceFor('Pending'));
  }
  await job.save();
  await renumberColumn(job.user, previousStatus);
  return true;
}

async function syncInterviewPipeline(job) {
  if (await advanceToInterviewing(job)) return true;
  if (await parkIfQuietPending(job)) return true;
  return false;
}

/** Moves jobs that were auto-closed from the calendar into Pending. */
async function migrateCalendarClosedToPending(userId) {
  const jobs = await Job.find({ user: userId, status: 'Closed', closedReason: AUTO_CLOSED_REASON }).sort({ order: 1 });
  if (!jobs.length) return false;
  let last = await Job.findOne({ user: userId, status: 'Pending' }).sort({ order: -1 }).select('order');
  let nextOrder = (last?.order ?? -1) + 1;
  for (const job of jobs) {
    job.status = 'Pending';
    job.order = nextOrder;
    nextOrder += 1;
    job.closedReason = '';
    job.statusHistory.push({ status: 'Pending', changedAt: new Date(), reason: AUTO_PENDING_REASON });
    if (!job.checklist.some((item) => item.stage === 'Pending')) {
      job.checklist.push(...guidanceFor('Pending'));
    }
    await job.save();
  }
  await renumberColumn(userId, 'Closed');
  await renumberColumn(userId, 'Pending');
  return true;
}

/**
 * Renumbers a column 0..n-1 in its current order. `pinned` puts one job at a
 * slot first. Only the `order` field is written, all in one round trip.
 */
async function renumberColumn(userId, status, pinned = null) {
  const filter = { user: userId, status };
  if (pinned) filter._id = { $ne: pinned.job._id };
  const column = await Job.find(filter).select('order').sort({ order: 1 }).lean();
  if (pinned) {
    const slot = column.filter((item) => item.order != null && item.order < pinned.order).length;
    column.splice(slot, 0, { _id: pinned.job._id, order: pinned.job.order });
  }
  await Job.bulkWrite(
    column
      .map((item, index) => (item.order === index ? null : { updateOne: { filter: { _id: item._id }, update: { order: index } } }))
      .filter(Boolean),
  );
}

const STANDARD_HIRING_STEPS = [
  'Recruiter screen',
  'Hiring manager',
  'Technical interview',
  'Final interview',
  'Offer',
];

function standardHiringProcess() {
  return STANDARD_HIRING_STEPS.map((name) => ({ name, date: null, done: false }));
}

function withDerived(jobDoc, options = {}) {
  const job = jobDoc.toJSON ? jobDoc.toJSON() : jobDoc;
  const stageItems = (job.checklist || []).filter((item) => item.stage === job.status);
  const doneCount = stageItems.filter((item) => item.done).length;
  for (const interview of job.interviews || []) {
    for (const attachment of interview.attachments || []) delete attachment.storedName;
  }

  const derived = {
    ...job,
    keywords: options.keywords === false ? { sections: [], total: 0 } : extractKeywords(job.description),
    guidance: {
      stage: job.status,
      total: stageItems.length,
      completed: doneCount,
      percent: stageItems.length ? Math.round((doneCount / stageItems.length) * 100) : 0,
    },
  };
  if (job.status === 'Pending') {
    derived.daysSinceLastEvent = daysSinceLastEvent(job);
  }
  return derived;
}

export function jobProfileNames(job, profileById) {
  const names = [];
  for (const item of job.resumes || []) {
    const fromLibrary = item.libraryResume ? profileById.get(String(item.libraryResume)) : '';
    const name = String(fromLibrary || item.name || '').trim();
    if (name && !names.includes(name)) names.push(name);
  }
  return names;
}

const LIST_FIELDS = [
  'title',
  'companyName',
  'company',
  'location',
  'url',
  'status',
  'closedReason',
  'order',
  'salaryMin',
  'salaryMax',
  'salaryCurrency',
  'excitement',
  'dateSaved',
  'dateApplied',
  'deadline',
  'followUp',
  'archived',
  'resumes',
  'contacts',
  'checklist',
  'interviews._id',
  'interviews.date',
  'interviews.startsAt',
  'interviews.endsAt',
  'interviews.updatedAt',
  'interviews.type',
  'interviews.format',
  'interviews.interviewers',
  'interviews.events.createdAt',
  'statusHistory',
].join(' ');

function interviewNeedsKind(interviews) {
  return interviews.length > 0 && interviews.every((interview) => !interview.type || interview.type === 'Other');
}

export const listMeetings = asyncHandler(async (req, res) => {
  const [jobs, library] = await Promise.all([
    Job.aggregate([
      { $match: { user: req.user._id, archived: false } },
      {
        $project: {
          title: 1,
          companyName: 1,
          status: 1,
          resumes: 1,
          interviews: {
            $map: {
              input: { $ifNull: ['$interviews', []] },
              as: 'interview',
              in: {
                _id: '$$interview._id',
                date: '$$interview.date',
                startsAt: '$$interview.startsAt',
                endsAt: '$$interview.endsAt',
                type: { $ifNull: ['$$interview.type', ''] },
                format: { $ifNull: ['$$interview.format', ''] },
                interviewers: { $ifNull: ['$$interview.interviewers', []] },
                hasConversation: {
                  $anyElementTrue: {
                    $map: {
                      input: { $ifNull: ['$$interview.conversation', []] },
                      as: 'entry',
                      in: {
                        $gt: [
                          { $strLenCP: { $trim: { input: { $ifNull: ['$$entry.message', ''] } } } },
                          0,
                        ],
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    ]),
    Resume.find({ user: req.user._id }).select('name').lean(),
  ]);
  const profileById = new Map(library.map((resume) => [String(resume._id), resume.name]));
  const kindIds = jobs
    .filter((job) => interviewNeedsKind(job.interviews || []))
    .map((job) => job._id);
  if (kindIds.length) {
    const fullJobs = await Job.find({ _id: { $in: kindIds }, user: req.user._id });
    await Promise.all(
      fullJobs.map(async (job) => {
        if (!applyInterviewKinds(job)) return;
        await job.save();
        const summary = jobs.find((item) => String(item._id) === String(job._id));
        if (!summary) return;
        job.interviews.forEach((interview, index) => {
          if (summary.interviews[index]) summary.interviews[index].type = interview.type || '';
        });
      }),
    );
  }

  const meetings = [];
  for (const job of jobs) {
    const interviews = job.interviews || [];
    const profiles = jobProfileNames(job, profileById);
    for (let index = 0; index < interviews.length; index += 1) {
      const interview = interviews[index];
      if (!interview.date && !interview.startsAt) continue;
      meetings.push({
        jobId: job._id,
        jobTitle: job.title,
        companyName: job.companyName,
        profiles,
        status: job.status,
        step: index + 1,
        interviewCount: interviews.length,
        hasConversation: Boolean(interview.hasConversation),
        lineup: interviews.map((item, itemIndex) => ({
          id: item._id,
          step: itemIndex + 1,
          type: item.type || '',
          date: item.date,
          startsAt: item.startsAt,
          interviewer: (item.interviewers || [])
            .map((person) => person.name)
            .filter(Boolean)
            .join(', '),
        })),
        interview: {
          _id: interview._id,
          date: interview.date,
          startsAt: interview.startsAt,
          endsAt: interview.endsAt,
          type: interview.type || '',
          format: interview.format || '',
          interviewers: (interview.interviewers || []).map((person) => ({
            _id: person._id,
            name: person.name,
            title: person.title || '',
          })),
          conversation: [],
          feedback: [],
          aiFeedback: [],
          attachments: [],
          practiceSessions: [],
        },
      });
    }
  }
  res.json({ meetings });
});

function parseDateTime(value, field) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw ApiError.badRequest(`${field} is not a valid time`);
  return date;
}

export const createMeeting = asyncHandler(async (req, res) => {
  const startsAt = parseDateTime(req.body.startsAt, 'Start');
  const endsAt = parseDateTime(req.body.endsAt, 'End');
  if (endsAt <= startsAt) throw ApiError.badRequest('End time must be after the start time');

  const interviewer = String(req.body.interviewer || '').trim();
  if (!interviewer) throw ApiError.badRequest('Interviewer name is required');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id, archived: false });
  if (!job) throw ApiError.notFound('Job not found');
  if (job.status === 'Closed') throw ApiError.badRequest('Choose an active job');

  const conversation = (Array.isArray(req.body.conversation) ? req.body.conversation : [])
    .map((entry) => ({
      speaker: String(entry?.speaker || '').trim().slice(0, 80),
      message: String(entry?.message || '').trim().slice(0, 4000),
    }))
    .filter((entry) => entry.message)
    .slice(0, 30);
  const aiFeedback = String(req.body.aiFeedback || req.body.feedback || '').trim().slice(0, 4000);

  job.interviews.push({
    date: req.body.date ? parseCalendarDate(req.body.date, 'Meeting date') : startsAt,
    startsAt,
    endsAt,
    type: interviewKind(job.interviews.length),
    interviewers: [{ name: interviewer.slice(0, 120), title: '' }],
    conversation,
    aiFeedback: aiFeedback ? [{ body: aiFeedback }] : [],
    updatedAt: new Date(),
  });
  if (!(await syncInterviewPipeline(job))) await job.save();
  const interview = job.interviews[job.interviews.length - 1];
  res.status(201).json({ job: withDerived(job), interviewId: interview._id });
});

export const listJobs = asyncHandler(async (req, res) => {
  const { status, search, sort = 'order', archived } = req.query;
  await migrateCalendarClosedToPending(req.user._id);
  const filter = { user: req.user._id };

  if (status) filter.status = { $in: String(status).split(',') };
  if (archived === 'true') filter.archived = true;
  else if (archived !== 'all') filter.archived = false;
  if (search) {
    const term = new RegExp(String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ title: term }, { companyName: term }, { location: term }];
  }

  const sortMap = {
    order: { status: 1, order: 1 },
    title: { title: 1 },
    company: { companyName: 1 },
    date: { dateSaved: -1 },
    deadline: { deadline: 1 },
    excitement: { excitement: -1 },
  };

  const jobs = await Job.find(filter).select(LIST_FIELDS).sort(sortMap[sort] || sortMap.order).lean();
  const staleIds = jobs
    .filter((job) => {
      const interviews = job.interviews || [];
      const needsAdvance =
        canAutoMoveInterviewPipeline(job) &&
        job.status !== 'Interviewing' &&
        shouldBeInterviewing(job);
      const needsPark =
        canAutoMoveInterviewPipeline(job) && job.status !== 'Pending' && isQuietEnoughForPending(job);
      return needsAdvance || needsPark || interviewNeedsKind(interviews);
    })
    .map((job) => job._id);
  if (staleIds.length) {
    const fullJobs = await Job.find({ _id: { $in: staleIds }, user: req.user._id });
    await Promise.all(
      fullJobs.map(async (job) => {
        const synced = await syncInterviewPipeline(job);
        if (applyInterviewKinds(job)) {
          if (!synced) await job.save();
        } else if (!synced) return;
        const summary = jobs.find((item) => String(item._id) === String(job._id));
        if (!summary) return;
        summary.status = job.status;
        summary.order = job.order;
        summary.checklist = job.checklist;
        summary.closedReason = job.closedReason;
        summary.statusHistory = job.statusHistory;
        summary.interviews = (job.interviews || []).map((interview) => ({
          _id: interview._id,
          date: interview.date,
          startsAt: interview.startsAt,
          endsAt: interview.endsAt,
          type: interview.type || '',
          format: interview.format || '',
          interviewers: interview.interviewers || [],
        }));
      }),
    );
  }
  res.json({ jobs: jobs.map((job) => withDerived(job, { keywords: false })) });
});

export const jobStats = asyncHandler(async (req, res) => {
  const rows = await Job.aggregate([
    { $match: { user: req.user._id, archived: false } },
    { $group: { _id: '$status', count: { $sum: 1 } } },
  ]);
  const counts = Object.fromEntries(JOB_STATUSES.map((status) => [status, 0]));
  for (const row of rows) counts[row._id] = row.count;
  res.json({ counts, total: Object.values(counts).reduce((sum, count) => sum + count, 0) });
});

export const getJob = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id }).populate(
    'contacts',
    'firstName lastName jobTitle email companyName linkedin',
  );
  if (!job) throw ApiError.notFound('Job not found');
  const synced = await syncInterviewPipeline(job);
  if (applyInterviewKinds(job) && !synced) await job.save();
  res.json({ job: withDerived(job) });
});

export const createJob = asyncHandler(async (req, res) => {
  const { title, companyName, status } = req.body;
  if (!title || !companyName) throw ApiError.badRequest('Job title and company name are required');
  if (status && !JOB_STATUSES.includes(status)) throw ApiError.badRequest('Unknown status');

  const jobStatus = status || 'Bookmarked';
  const closedReason = jobStatus === 'Closed' ? requireClosedReason(req.body.closedReason) : '';
  const last = await Job.findOne({ user: req.user._id, status: jobStatus })
    .sort({ order: -1 })
    .select('order');

  const editable = pickEditable(req.body);
  const createdOn = editable.dateSaved || new Date();

  const job = await Job.create({
    ...editable,
    title,
    companyName,
    status: jobStatus,
    closedReason,
    statusHistory: [{ status: jobStatus, changedAt: new Date(), reason: closedReason }],
    user: req.user._id,
    company: await linkCompany(req.user._id, companyName),
    order: (last?.order ?? -1) + 1,
    checklist: guidanceFor(jobStatus),
    hiringProcess: standardHiringProcess(),
    dateSaved: createdOn,
    dateApplied: editable.dateApplied || createdOn,
  });

  res.status(201).json({ job: withDerived(job) });
});

export const updateJob = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const update = pickEditable(req.body);
  if ('closedReason' in update) {
    update.closedReason =
      job.status === 'Closed'
        ? requireClosedReason(update.closedReason)
        : String(update.closedReason ?? '').trim().slice(0, CLOSED_REASON_LIMIT);
  }
  Object.assign(job, update);
  if ('companyName' in update) {
    job.company = await linkCompany(req.user._id, update.companyName);
  }

  await job.save();
  res.json({ job: withDerived(job) });
});

export const moveJob = asyncHandler(async (req, res) => {
  const { status, order } = req.body;
  if (!JOB_STATUSES.includes(status)) throw ApiError.badRequest('Unknown status');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const previousStatus = job.status;
  const targetOrder = Number.isFinite(Number(order)) ? Number(order) : 0;
  const closing = status === 'Closed' && previousStatus !== 'Closed';
  const closedReason = closing ? requireClosedReason(req.body.closedReason) : '';

  job.status = status;
  if (closing) job.closedReason = closedReason;
  if (previousStatus !== status) {
    job.statusHistory.push({ status, changedAt: new Date(), reason: closedReason });
    if (status === 'Applied' && !job.dateApplied) job.dateApplied = new Date();

    const hasStageItems = job.checklist.some((item) => item.stage === status);
    if (!hasStageItems) job.checklist.push(...guidanceFor(status));
  }

  // Save the job at the requested slot, then renumber both columns 0..n-1 to
  // keep `order` dense. Each column's order changes go out in one round trip.
  job.order = targetOrder;
  await job.save();
  await renumberColumn(req.user._id, status, { job, order: targetOrder });
  if (previousStatus !== status) await renumberColumn(req.user._id, previousStatus);

  const moved = await Job.findById(job._id).populate(
    'contacts',
    'firstName lastName jobTitle email companyName linkedin',
  );
  res.json({ job: withDerived(moved) });
});

export const addNote = asyncHandler(async (req, res) => {
  const body = String(req.body.body || '').trim();
  if (!body) throw ApiError.badRequest('Note text is required');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  if (!job.noteItems) job.noteItems = [];
  job.noteItems.push({ body });
  await job.save();
  res.status(201).json({ job: withDerived(job) });
});

export const updateNote = asyncHandler(async (req, res) => {
  const body = String(req.body.body || '').trim();
  if (!body) throw ApiError.badRequest('Note text is required');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const note = job.noteItems.id(req.params.noteId);
  if (!note) throw ApiError.notFound('Note not found');

  note.body = body;
  await job.save();
  res.json({ job: withDerived(job) });
});

export const deleteNote = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const note = job.noteItems.id(req.params.noteId);
  if (!note) throw ApiError.notFound('Note not found');

  note.deleteOne();
  await job.save();
  res.json({ job: withDerived(job) });
});

export const addTodo = asyncHandler(async (req, res) => {
  const text = String(req.body.text || '').trim();
  if (!text) throw ApiError.badRequest('To-do item needs text');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  job.todos.push({ text, done: false });
  await job.save();
  res.status(201).json({ job: withDerived(job) });
});

export const updateTodo = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const item = job.todos.id(req.params.todoId);
  if (!item) throw ApiError.notFound('To-do item not found');

  if ('done' in req.body) item.done = Boolean(req.body.done);
  if ('text' in req.body && String(req.body.text).trim()) item.text = String(req.body.text).trim();

  await job.save();
  res.json({ job: withDerived(job) });
});

export const deleteTodo = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const item = job.todos.id(req.params.todoId);
  if (!item) throw ApiError.notFound('To-do item not found');

  item.deleteOne();
  await job.save();
  res.json({ job: withDerived(job) });
});

export const addHiringStep = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');
  if (job.hiringProcess.length >= 30) throw ApiError.badRequest('A hiring process can have at most 30 steps');

  if (req.body.standard) {
    if (job.hiringProcess.length) throw ApiError.badRequest('Hiring process already has steps');
    job.hiringProcess.push(...standardHiringProcess());
  } else {
    const name = String(req.body.name || '').trim();
    if (!name) throw ApiError.badRequest('Hiring step needs a name');
    job.hiringProcess.push({ name: name.slice(0, 120), date: null, done: false });
  }

  await job.save();
  res.status(201).json({ job: withDerived(job) });
});

export const updateHiringStep = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const step = job.hiringProcess.id(req.params.stepId);
  if (!step) throw ApiError.notFound('Hiring step not found');

  if ('done' in req.body) step.done = Boolean(req.body.done);
  if ('name' in req.body) {
    const name = String(req.body.name || '').trim();
    if (!name) throw ApiError.badRequest('Hiring step needs a name');
    step.name = name.slice(0, 120);
  }
  if ('date' in req.body) step.date = parseInterviewDate(req.body.date);

  await job.save();
  res.json({ job: withDerived(job) });
});

export const reorderHiringProcess = asyncHandler(async (req, res) => {
  const order = req.body.order;
  if (!Array.isArray(order)) throw ApiError.badRequest('Order is required');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');
  if (order.length !== job.hiringProcess.length) {
    throw ApiError.badRequest('Order must include every hiring step');
  }

  const seen = new Set();
  const next = [];
  for (const id of order) {
    const key = String(id);
    if (seen.has(key)) throw ApiError.badRequest('Order lists a step more than once');
    seen.add(key);
    const step = job.hiringProcess.id(id);
    if (!step) throw ApiError.badRequest('Order includes an unknown step');
    next.push(step.toObject());
  }

  job.hiringProcess.splice(0, job.hiringProcess.length, ...next);
  await job.save();
  res.json({ job: withDerived(job) });
});

export const deleteHiringStep = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const step = job.hiringProcess.id(req.params.stepId);
  if (!step) throw ApiError.notFound('Hiring step not found');

  step.deleteOne();
  await job.save();
  res.json({ job: withDerived(job) });
});

export const addChecklistItem = asyncHandler(async (req, res) => {
  const { label } = req.body;
  if (!label?.trim()) throw ApiError.badRequest('Checklist item needs a label');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  job.checklist.push({ label: label.trim(), stage: job.status, done: false });
  await job.save();
  res.status(201).json({ job: withDerived(job) });
});

export const updateChecklistItem = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const item = job.checklist.id(req.params.itemId);
  if (!item) throw ApiError.notFound('Checklist item not found');

  if ('done' in req.body) item.done = Boolean(req.body.done);
  if ('label' in req.body && req.body.label.trim()) item.label = req.body.label.trim();

  await job.save();
  res.json({ job: withDerived(job) });
});

export const deleteChecklistItem = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const item = job.checklist.id(req.params.itemId);
  if (!item) throw ApiError.notFound('Checklist item not found');

  item.deleteOne();
  await job.save();
  res.json({ job: withDerived(job) });
});

function parseInterviewDate(value) {
  if (value === '' || value === null) return null;
  return parseCalendarDate(value, 'Interview date');
}

export const addInterview = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  job.interviews.push({ type: interviewKind(job.interviews.length), updatedAt: new Date() });
  if (!(await syncInterviewPipeline(job))) await job.save();
  const interview = job.interviews[job.interviews.length - 1];
  res.status(201).json({ job: withDerived(job), interviewId: interview._id });
});

export const updateInterview = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  if ('date' in req.body) interview.date = parseInterviewDate(req.body.date);
  if ('type' in req.body) {
    const type = String(req.body.type ?? '');
    if (type && !INTERVIEW_TYPES.includes(type)) throw ApiError.badRequest('Unknown interview type');
    interview.type = type;
  }
  if ('format' in req.body) {
    const format = String(req.body.format ?? '');
    if (format && !INTERVIEW_FORMATS.includes(format)) {
      throw ApiError.badRequest('Unknown interview format');
    }
    interview.format = format;
  }
  if ('startsAt' in req.body || 'endsAt' in req.body) {
    if (!req.body.startsAt || !req.body.endsAt) {
      throw ApiError.badRequest('Start and end times are required');
    }
    const startsAt = parseDateTime(req.body.startsAt, 'Start');
    const endsAt = parseDateTime(req.body.endsAt, 'End');
    if (endsAt <= startsAt) throw ApiError.badRequest('End time must be after the start time');
    interview.startsAt = startsAt;
    interview.endsAt = endsAt;
    interview.date = startsAt;
  }
  if ('interviewer' in req.body) {
    const name = String(req.body.interviewer || '').trim().slice(0, 120);
    if (!name) throw ApiError.badRequest('Interviewer name is required');
    interview.interviewers = [{ name, title: '' }];
  }
  if ('conversation' in req.body) {
    const message = String(req.body.conversation ?? '').trim();
    interview.conversation = message ? [{ speaker: '', message: conversationMessage(message) }] : [];
  }
  if ('feedback' in req.body) {
    const body = String(req.body.feedback ?? '').trim();
    if (body.length > CONVERSATION_LIMIT) throw ApiError.badRequest('Feedback is too long');
    interview.feedback = body ? [{ body }] : [];
  }
  if ('aiFeedback' in req.body) {
    const body = String(req.body.aiFeedback ?? '').trim();
    if (body.length > CONVERSATION_LIMIT) throw ApiError.badRequest('AI feedback is too long');
    interview.aiFeedback = body ? [{ body }] : [];
  }

  interview.updatedAt = new Date();
  if (!(await syncInterviewPipeline(job))) await job.save();
  res.json({ job: withDerived(job) });
});

export const deleteInterview = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  const storedNames = (interview.attachments || []).map((attachment) => attachment.storedName);
  interview.deleteOne();
  if (!(await syncInterviewPipeline(job))) await job.save();
  await Promise.all(storedNames.map((storedName) => removeStoredFile(storedName)));
  res.json({ job: withDerived(job) });
});

export const addInterviewer = asyncHandler(async (req, res) => {
  const name = String(req.body.name || '').trim();
  if (!name) throw ApiError.badRequest('Interviewer name is required');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  interview.interviewers.push({ name, title: String(req.body.title || '').trim() });
  interview.updatedAt = new Date();
  await job.save();
  res.status(201).json({ job: withDerived(job) });
});

export const deleteInterviewer = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  const interviewer = interview.interviewers.id(req.params.interviewerId);
  if (!interviewer) throw ApiError.notFound('Interviewer not found');

  interviewer.deleteOne();
  interview.updatedAt = new Date();
  await job.save();
  res.json({ job: withDerived(job) });
});

const CONVERSATION_LIMIT = 500_000;

function conversationMessage(value) {
  const message = String(value || '').trim();
  if (!message) throw ApiError.badRequest('Conversation message is required');
  if (message.length > CONVERSATION_LIMIT) throw ApiError.badRequest('Conversation is too long');
  return message;
}

export const addConversationEntry = asyncHandler(async (req, res) => {
  const message = conversationMessage(req.body.message);

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  if (!interview.conversation) interview.conversation = [];
  interview.conversation.push({
    speaker: String(req.body.speaker || '').trim(),
    message,
  });
  interview.updatedAt = new Date();
  await job.save();
  res.status(201).json({ job: withDerived(job) });
});

export const updateConversationEntry = asyncHandler(async (req, res) => {
  const message = conversationMessage(req.body.message);

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  const entry = interview.conversation.id(req.params.entryId);
  if (!entry) throw ApiError.notFound('Conversation entry not found');

  entry.message = message;
  if ('speaker' in req.body) entry.speaker = String(req.body.speaker || '').trim().slice(0, 80);
  interview.updatedAt = new Date();
  await job.save();
  res.json({ job: withDerived(job) });
});

export const deleteConversationEntry = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  const entry = interview.conversation.id(req.params.entryId);
  if (!entry) throw ApiError.notFound('Conversation entry not found');

  entry.deleteOne();
  interview.updatedAt = new Date();
  await job.save();
  res.json({ job: withDerived(job) });
});

export const addFeedback = asyncHandler(async (req, res) => {
  const body = String(req.body.body || '').trim();
  if (!body) throw ApiError.badRequest('Feedback is required');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  if (!interview.feedback) interview.feedback = [];
  interview.feedback.push({ body });
  interview.updatedAt = new Date();
  await job.save();
  res.status(201).json({ job: withDerived(job) });
});

export const deleteFeedback = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  const note = interview.feedback.id(req.params.feedbackId);
  if (!note) throw ApiError.notFound('Feedback not found');

  note.deleteOne();
  interview.updatedAt = new Date();
  await job.save();
  res.json({ job: withDerived(job) });
});

export const addAiFeedback = asyncHandler(async (req, res) => {
  const body = String(req.body.body || '').trim();
  if (!body) throw ApiError.badRequest('AI feedback is required');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  if (!interview.aiFeedback) interview.aiFeedback = [];
  interview.aiFeedback.push({ body });
  interview.updatedAt = new Date();
  await job.save();
  res.status(201).json({ job: withDerived(job) });
});

export const deleteAiFeedback = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  if (!interview.aiFeedback) interview.aiFeedback = [];
  const note = interview.aiFeedback.id(req.params.feedbackId);
  if (!note) throw ApiError.notFound('AI feedback not found');

  note.deleteOne();
  interview.updatedAt = new Date();
  await job.save();
  res.json({ job: withDerived(job) });
});

export const addPracticeSession = asyncHandler(async (req, res) => {
  const notes = String(req.body.notes || '').trim();
  if (!notes) throw ApiError.badRequest('Practice notes are required');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  interview.practiceSessions.push({ notes });
  interview.updatedAt = new Date();
  await job.save();
  res.status(201).json({ job: withDerived(job) });
});

const EVENT_LIMIT = 4000;

export const addInterviewEvent = asyncHandler(async (req, res) => {
  const text = String(req.body.text || '').trim();
  if (!text) throw ApiError.badRequest('Event text is required');
  if (text.length > EVENT_LIMIT) throw ApiError.badRequest('Event text is too long');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  const now = new Date();
  if (!interview.events) interview.events = [];
  interview.events.push({ text, createdAt: now });
  interview.updatedAt = now;
  if (!(await syncInterviewPipeline(job))) await job.save();
  res.status(201).json({ job: withDerived(job) });
});

export const deleteInterviewEvent = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  const item = (interview.events || []).id?.(req.params.eventId);
  if (!item) throw ApiError.notFound('Event not found');

  item.deleteOne();
  interview.updatedAt = new Date();
  if (!(await syncInterviewPipeline(job))) await job.save();
  res.json({ job: withDerived(job) });
});

export const addInterviewAttachment = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Choose a file to attach');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  const originalName = path.basename(req.file.originalname).slice(0, 180);
  const mimeType = ATTACHMENT_TYPES.get(extensionOf(originalName));
  const storedName = await saveUploadedFile(
    req.file,
    jobAttachmentPrefix(req.user.name, job.title),
    mimeType,
  );

  if (!interview.attachments) interview.attachments = [];
  interview.attachments.push({
    name: displayName(originalName),
    originalName,
    mimeType,
    size: req.file.size,
    storedName,
  });

  try {
    interview.updatedAt = new Date();
    await job.save();
  } catch (error) {
    await removeStoredFile(storedName);
    throw error;
  }

  res.status(201).json({ job: withDerived(job) });
});

export const downloadInterviewAttachment = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  const attachment = interview.attachments.id(req.params.attachmentId);
  if (!attachment) throw ApiError.notFound('Attachment not found');

  await sendStoredFile(res, attachment.storedName, attachment.originalName);
});

export const deleteInterviewAttachment = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const interview = job.interviews.id(req.params.interviewId);
  if (!interview) throw ApiError.notFound('Interview not found');

  const attachment = interview.attachments.id(req.params.attachmentId);
  if (!attachment) throw ApiError.notFound('Attachment not found');

  const storedName = attachment.storedName;
  attachment.deleteOne();
  interview.updatedAt = new Date();
  await job.save();
  await removeStoredFile(storedName);
  res.json({ job: withDerived(job) });
});

function jobFilePrefix(job, accountName) {
  const profile = (job.resumes || []).map((item) => String(item.name || '').trim()).find(Boolean);
  return jobAttachmentPrefix(profile || accountName, job.title);
}

export const addJobAttachment = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Choose a file to attach');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const originalName = path.basename(req.file.originalname).slice(0, 180);
  const mimeType = ATTACHMENT_TYPES.get(extensionOf(originalName));
  const storedName = await saveUploadedFile(req.file, jobFilePrefix(job, req.user.name), mimeType);

  if (!job.attachments) job.attachments = [];
  job.attachments.push({
    name: displayName(originalName),
    originalName,
    mimeType,
    size: req.file.size,
    storedName,
  });

  try {
    await job.save();
  } catch (error) {
    await removeStoredFile(storedName);
    throw error;
  }

  const updated = await jobWithContacts(job._id);
  res.status(201).json({ job: withDerived(updated) });
});

export const downloadJobAttachment = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const attachment = job.attachments?.id(req.params.attachmentId);
  if (!attachment) throw ApiError.notFound('Attachment not found');

  await sendStoredFile(res, attachment.storedName, attachment.originalName);
});

export const deleteJobAttachment = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const attachment = job.attachments?.id(req.params.attachmentId);
  if (!attachment) throw ApiError.notFound('Attachment not found');

  const storedName = attachment.storedName;
  attachment.deleteOne();
  await job.save();
  await removeStoredFile(storedName);

  const updated = await jobWithContacts(job._id);
  res.json({ job: withDerived(updated) });
});

export const linkLibraryResume = asyncHandler(async (req, res) => {
  const resume = await Resume.findOne({ _id: req.body.resumeId, user: req.user._id });
  if (!resume) throw ApiError.notFound('Resume not found');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const alreadyLinked = job.resumes.some(
    (item) => item.libraryResume && String(item.libraryResume) === String(resume._id),
  );
  if (alreadyLinked) throw ApiError.badRequest('That resume is already linked to this job');

  job.resumes.push({
    name: resume.name,
    originalName: resume.originalName,
    url: '',
    isTailored: Boolean(req.body.isTailored),
    libraryResume: resume._id,
  });
  await job.save();
  res.status(201).json({ job: withDerived(job) });
});

export const addResume = asyncHandler(async (req, res) => {
  const { name, url = '', isTailored = false } = req.body;
  if (!name?.trim()) throw ApiError.badRequest('Resume name is required');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  job.resumes.push({ name: name.trim(), url: url.trim(), isTailored: Boolean(isTailored) });
  await job.save();
  res.status(201).json({ job: withDerived(job) });
});

export const deleteResume = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const resume = job.resumes.id(req.params.resumeId);
  if (!resume) throw ApiError.notFound('Resume not found');

  resume.deleteOne();
  await job.save();
  res.json({ job: withDerived(job) });
});

const CONTACT_FIELDS = 'firstName lastName jobTitle email companyName linkedin';

async function jobWithContacts(id) {
  return Job.findById(id).populate('contacts', CONTACT_FIELDS);
}

export const connectCompany = asyncHandler(async (req, res) => {
  const company = await Company.findOne({ _id: req.body.companyId, user: req.user._id });
  if (!company) throw ApiError.notFound('Company not found');

  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  job.company = company._id;
  job.companyName = company.name;
  await job.save();

  const updated = await jobWithContacts(job._id);
  res.json({ job: withDerived(updated) });
});

export const disconnectCompany = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  job.company = null;
  await job.save();

  const updated = await jobWithContacts(job._id);
  res.json({ job: withDerived(updated) });
});

export const linkContact = asyncHandler(async (req, res) => {
  const { contactId } = req.body;
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  const contact = await Contact.findOne({ _id: contactId, user: req.user._id });
  if (!contact) throw ApiError.notFound('Contact not found');

  await Job.updateOne({ _id: job._id }, { $addToSet: { contacts: contact._id } });
  await Contact.updateOne({ _id: contact._id }, { $addToSet: { relatedJobs: job._id } });

  const updated = await Job.findById(job._id).populate(
    'contacts',
    'firstName lastName jobTitle email companyName linkedin',
  );
  res.json({ job: withDerived(updated) });
});

export const unlinkContact = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');

  await Job.updateOne({ _id: job._id }, { $pull: { contacts: req.params.contactId } });
  await Contact.updateOne({ _id: req.params.contactId }, { $pull: { relatedJobs: job._id } });

  const updated = await Job.findById(job._id).populate(
    'contacts',
    'firstName lastName jobTitle email companyName linkedin',
  );
  res.json({ job: withDerived(updated) });
});

export const deleteJob = asyncHandler(async (req, res) => {
  const job = await Job.findOneAndDelete({ _id: req.params.id, user: req.user._id });
  if (!job) throw ApiError.notFound('Job not found');
  const storedNames = [
    ...(job.attachments || []).map((attachment) => attachment.storedName),
    ...(job.interviews || []).flatMap((interview) =>
      (interview.attachments || []).map((attachment) => attachment.storedName),
    ),
  ];
  await Contact.updateMany({ user: req.user._id }, { $pull: { relatedJobs: job._id } });
  await Promise.all(storedNames.map((storedName) => removeStoredFile(storedName)));
  res.status(204).end();
});

function sendArchive(res, zip, filename) {
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${filename.replace(/"/g, '')}"`);
  res.send(zip);
}

function groupArchiveItems(jobs, items) {
  const byId = new Map(jobs.map((job) => [String(job._id), job]));
  const groups = [];
  const indexByJob = new Map();

  for (const item of items) {
    const job = byId.get(item.jobId);
    if (!job) continue;
    let index = indexByJob.get(item.jobId);
    if (index === undefined) {
      index = groups.length;
      indexByJob.set(item.jobId, index);
      groups.push({ job, interviewIds: item.all ? null : new Set() });
    }
    if (item.all) groups[index].interviewIds = null;
    else if (item.interviewId && groups[index].interviewIds) groups[index].interviewIds.add(item.interviewId);
  }

  return groups;
}

export const downloadJobArchive = asyncHandler(async (req, res) => {
  const job = await Job.findOne({ _id: req.params.id, user: req.user._id }).lean();
  if (!job) throw ApiError.notFound('Job not found');
  sendArchive(res, buildJobArchive([{ job, interviewIds: null }]), archiveFilename(job));
});

export const downloadJobsArchive = asyncHandler(async (req, res) => {
  const raw = Array.isArray(req.body?.items) ? req.body.items : null;
  if (!raw?.length) throw ApiError.badRequest('Select at least one item');
  if (raw.length > 500) throw ApiError.badRequest('Select 500 items or fewer');

  const items = [];
  for (const item of raw) {
    const jobId = String(item?.jobId || '').trim();
    if (!jobId) throw ApiError.badRequest('Each item needs a job');
    const interviewId = String(item?.interviewId || '').trim();
    items.push({ jobId, interviewId, all: !interviewId });
  }

  const ids = [...new Set(items.map((item) => item.jobId))];
  const jobs = await Job.find({ user: req.user._id, _id: { $in: ids } }).lean();
  const groups = groupArchiveItems(jobs, items);
  if (!groups.length) throw ApiError.notFound('Job not found');

  sendArchive(res, buildJobArchive(groups), archiveFilename(groups.length === 1 ? groups[0].job : null));
});

export const exportJobs = asyncHandler(async (req, res) => {
  const jobs = await Job.find({ user: req.user._id }).sort({ dateSaved: -1 }).lean();
  const csv = toCsv(
    [
      { key: 'title', label: 'Job Position' },
      { key: 'companyName', label: 'Company' },
      { key: 'salaryMax', label: 'Max Salary' },
      { key: 'location', label: 'Location' },
      { key: 'status', label: 'Status' },
      { key: 'dateSaved', label: 'Date Saved' },
      { key: 'deadline', label: 'Deadline' },
      { key: 'dateApplied', label: 'Date Applied' },
      { key: 'followUp', label: 'Follow up' },
      { key: 'excitement', label: 'Excitement' },
      { key: 'url', label: 'URL' },
    ],
    jobs,
  );
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="jobs.csv"');
  res.send(csv);
});
