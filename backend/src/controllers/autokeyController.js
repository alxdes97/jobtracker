import mongoose from '../db/mongoose.js';
import { Job } from '../models/Job.js';
import { AutoKeyNotice } from '../models/AutoKeyNotice.js';
import { AutoKeyConfig } from '../models/AutoKeyConfig.js';
import { Resume } from '../models/Resume.js';
import { jobProfileNames } from './jobController.js';
import { ApiError, asyncHandler } from '../utils/apiError.js';
import { HORIZON_MS, describeReminder } from '../utils/autokeySchedule.js';
import { jobLastActivity, noticesSent, staleJobs } from '../utils/staleJobs.js';
import { StaleJobNotice } from '../models/StaleJobNotice.js';
import { exportAutoKeyConfig, normalizeAutoKeyConfig, publicAutoKeyConfig } from '../utils/autokeyConfig.js';

function upcomingInterviews(jobs, now) {
  const until = now.getTime() + HORIZON_MS;
  const found = [];
  for (const job of jobs) {
    const interviews = job.interviews || [];
    for (let index = 0; index < interviews.length; index += 1) {
      const interview = interviews[index];
      if (!interview.startsAt) continue;
      const start = new Date(interview.startsAt);
      const time = start.getTime();
      if (Number.isNaN(time) || time <= now.getTime() || time > until) continue;
      found.push({ job, interview, step: index + 1, start });
    }
  }
  return found;
}

export const listReminders = asyncHandler(async (req, res) => {
  const now = new Date();
  const jobs = await Job.find({ user: req.user._id, archived: false }).select(
    'title companyName interviews resumes',
  );
  const candidates = upcomingInterviews(jobs, now);
  const library = candidates.length
    ? await Resume.find({ user: req.user._id }).select('name').lean()
    : [];
  const profileById = new Map(library.map((resume) => [String(resume._id), resume.name]));
  for (const item of candidates) item.resumes = jobProfileNames(item.job, profileById);
  const ids = candidates.map((item) => item.interview._id);
  const notices = ids.length
    ? await AutoKeyNotice.find({ user: req.user._id, interview: { $in: ids } })
    : [];
  const lastByInterview = new Map(
    notices.map((notice) => [String(notice.interview), notice.lastNotifiedAt]),
  );
  const upcoming = candidates
    .map((item) =>
      describeReminder(item, now, lastByInterview.get(String(item.interview._id)) || null),
    )
    .sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt));
  res.json({
    now: now.toISOString(),
    upcoming,
    due: upcoming.filter((item) => item.due),
  });
});

function quietJobs(userId) {
  return Job.find({ user: userId, archived: false }).select('title companyName status archived interviews');
}

export const listStaleJobs = asyncHandler(async (req, res) => {
  const now = new Date();
  const [jobs, notices] = await Promise.all([
    quietJobs(req.user._id),
    StaleJobNotice.find({ user: req.user._id }),
  ]);
  const noticeByJob = new Map(notices.map((notice) => [String(notice.job), notice]));
  const quiet = staleJobs(jobs, now, noticeByJob);
  res.json({ now: now.toISOString(), jobs: quiet, due: quiet.filter((item) => item.due) });
});

export const ackStaleJobs = asyncHandler(async (req, res) => {
  const ids = req.body?.jobIds;
  if (!Array.isArray(ids)) throw ApiError.badRequest('jobIds must be a list');
  const requested = new Set(
    ids.map((id) => String(id)).filter((id) => mongoose.isValidObjectId(id)).slice(0, 100),
  );
  if (!requested.size) {
    res.json({ acknowledged: [] });
    return;
  }

  const [jobs, notices] = await Promise.all([
    quietJobs(req.user._id),
    StaleJobNotice.find({ user: req.user._id }),
  ]);
  const noticeByJob = new Map(notices.map((notice) => [String(notice.job), notice]));
  const now = new Date();
  const acknowledged = [];
  await Promise.all(
    jobs
      .filter((job) => requested.has(String(job._id)))
      .map(async (job) => {
        const activity = jobLastActivity(job);
        if (activity === null) return;
        const id = String(job._id);
        const sent = noticesSent(noticeByJob.get(id), activity);
        await StaleJobNotice.updateOne(
          { user: req.user._id, job: id },
          {
            $set: {
              user: req.user._id,
              job: id,
              count: sent + 1,
              lastNotifiedAt: now,
              activityAt: new Date(activity),
            },
          },
          { upsert: true },
        );
        acknowledged.push(id);
      }),
  );
  res.json({ acknowledged });
});

export const ackReminders = asyncHandler(async (req, res) => {
  const ids = req.body?.interviewIds;
  if (!Array.isArray(ids)) throw ApiError.badRequest('interviewIds must be a list');
  const requested = [...new Set(ids.map((id) => String(id)))].slice(0, 50);
  const valid = requested.filter((id) => mongoose.isValidObjectId(id));
  if (!valid.length) {
    res.json({ acknowledged: [] });
    return;
  }

  const jobs = await Job.find({
    user: req.user._id,
    'interviews._id': { $in: valid },
  }).select('interviews._id');
  const owned = [];
  for (const job of jobs) {
    for (const interview of job.interviews) {
      const id = String(interview._id);
      if (valid.includes(id)) owned.push(id);
    }
  }
  const now = new Date();
  await Promise.all(
    owned.map((id) =>
      AutoKeyNotice.updateOne(
        { user: req.user._id, interview: id },
        { $set: { lastNotifiedAt: now, user: req.user._id, interview: id } },
        { upsert: true },
      ),
    ),
  );
  res.json({ acknowledged: owned });
});

async function readConfig(userId) {
  const doc = await AutoKeyConfig.findOne({ user: userId });
  return publicAutoKeyConfig(doc);
}

async function writeConfig(userId, body) {
  const config = normalizeAutoKeyConfig(body);
  const doc = await AutoKeyConfig.findOneAndUpdate(
    { user: userId },
    {
      user: userId,
      bindings: config.bindings,
      clipboardTransform: {
        enabled: config.clipboard_transform.enabled,
        pairs: config.clipboard_transform.pairs,
      },
    },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
  return publicAutoKeyConfig(doc);
}

export const getConfig = asyncHandler(async (req, res) => {
  res.json(await readConfig(req.user._id));
});

export const saveConfig = asyncHandler(async (req, res) => {
  res.json(await writeConfig(req.user._id, req.body));
});

export const exportConfig = asyncHandler(async (req, res) => {
  const config = await readConfig(req.user._id);
  res.set('Content-Disposition', 'attachment; filename="autokey-config.json"');
  res.json(exportAutoKeyConfig(config));
});

export const importConfig = asyncHandler(async (req, res) => {
  res.json(await writeConfig(req.user._id, req.body));
});
