import { zipStored } from './zip.js';

function ordinal(index) {
  const n = index + 1;
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  if (n % 10 === 1) return `${n}st`;
  if (n % 10 === 2) return `${n}nd`;
  if (n % 10 === 3) return `${n}rd`;
  return `${n}th`;
}

export function interviewStepLabel(index) {
  return `${ordinal(index)} Interview`;
}

function safeSegment(value) {
  const cleaned = String(value || '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || 'job';
}

function formatWhen(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toISOString();
}

function descriptionText(job) {
  const body = String(job.description || '').trim() || 'No job description.';
  return [
    `Title: ${job.title || ''}`,
    `Company: ${job.companyName || ''}`,
    `Location: ${job.location || ''}`,
    `URL: ${job.url || ''}`,
    `Status: ${job.status || ''}`,
    '',
    body,
    '',
  ].join('\n');
}

function interviewText(job, interview, index) {
  const people = (interview.interviewers || [])
    .map((person) => String(person?.name || '').trim())
    .filter(Boolean)
    .join(', ');
  const entries = interview.conversation || [];
  const conversation = entries.length
    ? entries
        .map((entry) => {
          const message = String(entry?.message || '').trim();
          const speaker = String(entry?.speaker || '').trim();
          if (!message) return '';
          return speaker ? `${speaker}\n${message}` : message;
        })
        .filter(Boolean)
        .join('\n\n') || 'No conversation history.'
    : 'No conversation history.';

  return [
    interviewStepLabel(index),
    `Job: ${job.title || ''}`,
    `Company: ${job.companyName || ''}`,
    `Type: ${interview.type || ''}`,
    `Format: ${interview.format || ''}`,
    `When: ${formatWhen(interview.startsAt || interview.date)}`,
    `Interviewers: ${people}`,
    '',
    'Conversation',
    conversation,
    '',
  ].join('\n');
}

/**
 * @param {Array<{ job: object, interviewIds: Set<string> | null }>} groups
 * interviewIds null means every interview on the job.
 */
export function buildJobArchive(groups) {
  const used = new Map();
  const files = [];

  for (const { job, interviewIds } of groups) {
    let folder = safeSegment(`${job.companyName || 'Company'} - ${job.title || 'Job'}`);
    const seen = used.get(folder) || 0;
    used.set(folder, seen + 1);
    if (seen) folder = `${folder} (${seen + 1})`;

    files.push({
      name: `${folder}/job-description.txt`,
      data: Buffer.from(descriptionText(job), 'utf8'),
    });

    (job.interviews || []).forEach((interview, index) => {
      const id = String(interview._id || '');
      if (interviewIds && !interviewIds.has(id)) return;
      files.push({
        name: `${folder}/${safeSegment(interviewStepLabel(index))}.txt`,
        data: Buffer.from(interviewText(job, interview, index), 'utf8'),
      });
    });
  }

  return zipStored(files);
}

export function archiveFilename(job) {
  if (!job) return 'jobs.zip';
  return `${safeSegment(`${job.companyName || 'Company'} - ${job.title || 'Job'}`)}.zip`;
}
