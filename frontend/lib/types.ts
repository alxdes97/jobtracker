export const JOB_STATUSES = [
  'Bookmarked',
  'Applying',
  'Applied',
  'Interviewing',
  'Pending',
  'Negotiating',
  'Offer Accepted',
  'Closed',
] as const;

export type JobStatus = (typeof JOB_STATUSES)[number];

/** Statuses rendered as kanban columns; "Closed" is reachable from a job page. */
export const PIPELINE_STATUSES: JobStatus[] = JOB_STATUSES.filter((status) => status !== 'Closed');

export interface User {
  _id: string;
  name: string;
  email: string;
}

export interface NoteItem {
  _id: string;
  body: string;
  createdAt: string;
}

export interface TodoItem {
  _id: string;
  text: string;
  done: boolean;
}

export interface ChecklistItem {
  _id: string;
  label: string;
  stage: JobStatus;
  done: boolean;
}

export interface HiringStep {
  _id: string;
  name: string;
  date: string | null;
  done: boolean;
}

export const INTERVIEW_TYPES = [
  'Phone Screen',
  'Recruiter',
  'Hiring Manager',
  'Technical',
  'Behavioral',
  'Panel',
  'Final',
  'Other',
] as const;

export const INTERVIEW_FORMATS = ['Phone', 'Video', 'In Person', 'Hybrid'] as const;

export interface Interviewer {
  _id: string;
  name: string;
  title: string;
}

export interface ConversationEntry {
  _id: string;
  speaker: string;
  message: string;
  createdAt: string;
}

export interface FeedbackNote {
  _id: string;
  body: string;
  createdAt: string;
}

export interface PracticeSession {
  _id: string;
  notes: string;
  createdAt: string;
}

export interface InterviewAttachment {
  _id: string;
  name: string;
  originalName: string;
  mimeType: string;
  size: number;
  createdAt: string;
}

export interface InterviewEvent {
  _id: string;
  text: string;
  createdAt: string;
}

export interface Interview {
  _id: string;
  updatedAt?: string | null;
  events?: InterviewEvent[];
  date: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
  type: string;
  format: string;
  interviewers: Interviewer[];
  conversation: ConversationEntry[];
  feedback: FeedbackNote[];
  aiFeedback?: FeedbackNote[];
  attachments: InterviewAttachment[];
  practiceSessions: PracticeSession[];
}

export interface JobResume {
  _id: string;
  name: string;
  originalName?: string;
  url: string;
  isTailored: boolean;
  libraryResume?: string | null;
  attachedAt: string;
}

export interface Keyword {
  term: string;
  label: string;
  count: number;
}

export interface KeywordSection {
  key: string;
  label: string;
  keywords: Keyword[];
}

export interface JobContact {
  _id: string;
  firstName: string;
  lastName?: string;
  jobTitle?: string;
  email?: string;
  companyName?: string;
  linkedin?: string;
}

export interface MeetingLineupItem {
  id: string;
  step: number;
  type: string;
  date: string | null;
  startsAt?: string | null;
  interviewer: string;
}

export interface CalendarMeeting {
  jobId: string;
  jobTitle: string;
  companyName: string;
  profiles: string[];
  status: JobStatus;
  step: number;
  interviewCount: number;
  lineup: MeetingLineupItem[];
  hasConversation?: boolean;
  interview: Interview;
}

export interface Job {
  _id: string;
  title: string;
  companyName: string;
  closedReason?: string;
  company: string | null;
  location: string;
  url: string;
  description: string;
  status: JobStatus;
  /** Pending only: whole days since last event once the quiet-notice threshold is met; otherwise null. */
  daysSinceLastEvent?: number | null;
  order: number;
  salaryMin: number | null;
  salaryMax: number | null;
  salaryCurrency: string;
  excitement: number;
  dateSaved: string;
  dateApplied: string | null;
  deadline: string | null;
  followUp: string | null;
  notes: string;
  noteItems: NoteItem[];
  checklist: ChecklistItem[];
  hiringProcess: HiringStep[];
  todos: TodoItem[];
  interviews: Interview[];
  resumes: JobResume[];
  attachments: InterviewAttachment[];
  contacts: JobContact[];
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  keywords: { sections: KeywordSection[]; total: number };
  guidance: { stage: JobStatus; total: number; completed: number; percent: number };
}

export interface Contact {
  _id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  jobTitle: string;
  companyName: string;
  company: string | null;
  email: string;
  linkedin: string;
  twitter: string;
  location: string;
  phone: string;
  relationship: string;
  goal: string;
  status: string;
  dateSaved: string;
  lastContacted: string | null;
  followUp: string | null;
  notes: string;
  relatedJobs: Array<{ _id: string; title: string; companyName: string; status: JobStatus }> | string[];
}

export interface Company {
  _id: string;
  name: string;
  industry: string;
  size: string;
  type: string;
  location: string;
  website: string;
  linkedin: string;
  yearFounded: number | null;
  notes: string;
  jobCount: number;
  contactCount: number;
}

export interface CompanyTrackCommit {
  _id: string;
  roles: string[];
  trackedAt: string;
  lastViewedAt: string | null;
}

export interface CompanyTrack {
  _id: string;
  name: string;
  website: string;
  domain: string;
  url: string;
  pageTitle: string;
  note: string;
  trackedAt: string;
  lastTrackedAt: string;
  roles: string[];
  addedRoles: string[];
  removedRoles: string[];
  hasChanges: boolean;
  commits: CompanyTrackCommit[];
  company: { _id: string; name: string; website: string } | string | null;
}

export interface ResumeFile {
  _id: string;
  name: string;
  originalName: string;
  mimeType: string;
  size: number;
  createdAt: string;
  updatedAt: string;
}

export interface EmailTemplate {
  _id: string;
  name: string;
  subject: string;
  body: string;
  category: string;
}

export interface ApplicationSubmitter {
  _id: string;
  name: string;
  email: string;
  extensionVersion?: string;
  extensionSeenAt?: string | null;
  createdAt: string;
}

export interface ExtensionRelease {
  _id: string;
  key: string;
  name: string;
  version: string;
}

export interface ApplicationField {
  label: string;
  name: string;
  value: string;
}

export interface TrackedApplication {
  _id: string;
  submitter: string | null;
  submitterEmail: string;
  submitterName: string;
  url: string;
  domain: string;
  title: string;
  company: string;
  pageTitle: string;
  pageKey?: string;
  sessionId?: string;
  submitted?: boolean;
  fields: ApplicationField[];
  appliedAt: string;
}

export interface Meta {
  jobStatuses: JobStatus[];
  contactRelationships: string[];
  contactGoals: string[];
  contactStatuses: string[];
  companySizes: string[];
  companyTypes: string[];
}
