import type {
  CalendarMeeting,
  Company,
  CompanyTrack,
  Contact,
  EmailTemplate,
  ApplicationSubmitter,
  ExtensionRelease,
  TrackedApplication,
  Job,
  JobStatus,
  Meta,
  ResumeFile,
  User,
} from './types';

const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api';
const TOKEN_KEY = 'job-tracker-token';

export class ApiError extends Error {
  status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const tokenStore = {
  get(): string | null {
    if (typeof window === 'undefined') return null;
    return window.localStorage.getItem(TOKEN_KEY);
  },
  set(token: string) {
    window.localStorage.setItem(TOKEN_KEY, token);
  },
  clear() {
    window.localStorage.removeItem(TOKEN_KEY);
  },
};

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = tokenStore.get();
  const response = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...options.headers,
    },
  });

  if (response.status === 204) return undefined as T;

  const isJson = response.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? await response.json() : await response.text();

  if (!response.ok) {
    const message =
      typeof payload === 'string' ? payload : payload?.error || 'Request failed';
    throw new ApiError(response.status, message);
  }

  return payload as T;
}

const body = (data: unknown) => JSON.stringify(data);

export const api = {
  meta: () => request<Meta>('/meta'),

  register: (data: { name: string; email: string; password: string }) =>
    request<{ token: string; user: User }>('/auth/register', { method: 'POST', body: body(data) }),
  login: (data: { email: string; password: string }) =>
    request<{ token: string; user: User }>('/auth/login', { method: 'POST', body: body(data) }),
  me: () => request<{ user: User }>('/auth/me'),

  listMeetings: () => request<{ meetings: CalendarMeeting[] }>('/calendar'),
  createMeeting: (
    id: string,
    data: {
      startsAt: string;
      endsAt: string;
      date: string;
      interviewer: string;
      conversation: { speaker: string; message: string }[];
      aiFeedback: string;
    },
  ) => request<{ job: Job; interviewId: string }>(`/jobs/${id}/meetings`, { method: 'POST', body: body(data) }),
  listJobs: (params: { search?: string; sort?: string; status?: string } = {}) => {
    const query = new URLSearchParams(
      Object.entries(params).filter(([, value]) => Boolean(value)) as [string, string][],
    ).toString();
    return request<{ jobs: Job[] }>(`/jobs${query ? `?${query}` : ''}`);
  },
  jobStats: () => request<{ counts: Record<JobStatus, number>; total: number }>('/jobs/stats'),
  getJob: (id: string) => request<{ job: Job }>(`/jobs/${id}`),
  createJob: (data: Partial<Job>) =>
    request<{ job: Job }>('/jobs', { method: 'POST', body: body(data) }),
  updateJob: (id: string, data: Partial<Job>) =>
    request<{ job: Job }>(`/jobs/${id}`, { method: 'PATCH', body: body(data) }),
  moveJob: (id: string, data: { status: JobStatus; order: number; closedReason?: string }) =>
    request<{ job: Job }>(`/jobs/${id}/move`, { method: 'PATCH', body: body(data) }),
  deleteJob: (id: string) => request<void>(`/jobs/${id}`, { method: 'DELETE' }),

  addNote: (id: string, bodyText: string) =>
    request<{ job: Job }>(`/jobs/${id}/notes`, { method: 'POST', body: body({ body: bodyText }) }),
  updateNote: (id: string, noteId: string, bodyText: string) =>
    request<{ job: Job }>(`/jobs/${id}/notes/${noteId}`, {
      method: 'PATCH',
      body: body({ body: bodyText }),
    }),
  deleteNote: (id: string, noteId: string) =>
    request<{ job: Job }>(`/jobs/${id}/notes/${noteId}`, { method: 'DELETE' }),

  addTodo: (id: string, text: string) =>
    request<{ job: Job }>(`/jobs/${id}/todos`, { method: 'POST', body: body({ text }) }),
  updateTodo: (id: string, todoId: string, data: { done?: boolean; text?: string }) =>
    request<{ job: Job }>(`/jobs/${id}/todos/${todoId}`, { method: 'PATCH', body: body(data) }),
  deleteTodo: (id: string, todoId: string) =>
    request<{ job: Job }>(`/jobs/${id}/todos/${todoId}`, { method: 'DELETE' }),

  addHiringStep: (id: string, name: string) =>
    request<{ job: Job }>(`/jobs/${id}/hiring-process`, { method: 'POST', body: body({ name }) }),
  useStandardHiringProcess: (id: string) =>
    request<{ job: Job }>(`/jobs/${id}/hiring-process`, {
      method: 'POST',
      body: body({ standard: true }),
    }),
  updateHiringStep: (
    id: string,
    stepId: string,
    data: { name?: string; date?: string | null; done?: boolean },
  ) =>
    request<{ job: Job }>(`/jobs/${id}/hiring-process/${stepId}`, {
      method: 'PATCH',
      body: body(data),
    }),
  deleteHiringStep: (id: string, stepId: string) =>
    request<{ job: Job }>(`/jobs/${id}/hiring-process/${stepId}`, { method: 'DELETE' }),
  reorderHiringProcess: (id: string, order: string[]) =>
    request<{ job: Job }>(`/jobs/${id}/hiring-process`, { method: 'PATCH', body: body({ order }) }),

  addChecklistItem: (id: string, label: string) =>
    request<{ job: Job }>(`/jobs/${id}/checklist`, { method: 'POST', body: body({ label }) }),
  updateChecklistItem: (id: string, itemId: string, data: { done?: boolean; label?: string }) =>
    request<{ job: Job }>(`/jobs/${id}/checklist/${itemId}`, {
      method: 'PATCH',
      body: body(data),
    }),
  deleteChecklistItem: (id: string, itemId: string) =>
    request<{ job: Job }>(`/jobs/${id}/checklist/${itemId}`, { method: 'DELETE' }),

  addInterview: (id: string) =>
    request<{ job: Job; interviewId: string }>(`/jobs/${id}/interviews`, { method: 'POST' }),
  updateInterview: (
    id: string,
    interviewId: string,
    data: {
      date?: string | null;
      type?: string;
      format?: string;
      startsAt?: string;
      endsAt?: string;
      interviewer?: string;
      conversation?: string;
      feedback?: string;
      aiFeedback?: string;
    },
  ) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}`, {
      method: 'PATCH',
      body: body(data),
    }),
  deleteInterview: (id: string, interviewId: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}`, { method: 'DELETE' }),
  addInterviewer: (id: string, interviewId: string, data: { name: string; title?: string }) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/interviewers`, {
      method: 'POST',
      body: body(data),
    }),
  deleteInterviewer: (id: string, interviewId: string, interviewerId: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/interviewers/${interviewerId}`, {
      method: 'DELETE',
    }),
  addConversation: (id: string, interviewId: string, data: { speaker?: string; message: string }) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/conversation`, {
      method: 'POST',
      body: body(data),
    }),
  updateConversation: (id: string, interviewId: string, entryId: string, message: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/conversation/${entryId}`, {
      method: 'PATCH',
      body: body({ message }),
    }),
  deleteConversation: (id: string, interviewId: string, entryId: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/conversation/${entryId}`, {
      method: 'DELETE',
    }),
  addFeedback: (id: string, interviewId: string, bodyText: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/feedback`, {
      method: 'POST',
      body: body({ body: bodyText }),
    }),
  addInterviewEvent: (id: string, interviewId: string, text: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/events`, {
      method: 'POST',
      body: body({ text }),
    }),
  deleteInterviewEvent: (id: string, interviewId: string, eventId: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/events/${eventId}`, {
      method: 'DELETE',
    }),
  deleteFeedback: (id: string, interviewId: string, feedbackId: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/feedback/${feedbackId}`, {
      method: 'DELETE',
    }),
  addAiFeedback: (id: string, interviewId: string, bodyText: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/ai-feedback`, {
      method: 'POST',
      body: body({ body: bodyText }),
    }),
  deleteAiFeedback: (id: string, interviewId: string, feedbackId: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/ai-feedback/${feedbackId}`, {
      method: 'DELETE',
    }),
  addPracticeSession: (id: string, interviewId: string, notes: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/practice`, {
      method: 'POST',
      body: body({ notes }),
    }),
  uploadInterviewAttachment: async (id: string, interviewId: string, file: File) => {
    const token = tokenStore.get();
    const form = new FormData();
    form.append('file', file);
    const response = await fetch(`${API_URL}/jobs/${id}/interviews/${interviewId}/attachments`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new ApiError(response.status, payload?.error || 'Upload failed');
    return payload as { job: Job };
  },
  deleteInterviewAttachment: (id: string, interviewId: string, attachmentId: string) =>
    request<{ job: Job }>(`/jobs/${id}/interviews/${interviewId}/attachments/${attachmentId}`, {
      method: 'DELETE',
    }),
  uploadJobAttachment: async (id: string, file: File) => {
    const token = tokenStore.get();
    const form = new FormData();
    form.append('file', file);
    const response = await fetch(`${API_URL}/jobs/${id}/attachments`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) throw new ApiError(response.status, payload?.error || 'Upload failed');
    return payload as { job: Job };
  },
  deleteJobAttachment: (id: string, attachmentId: string) =>
    request<{ job: Job }>(`/jobs/${id}/attachments/${attachmentId}`, { method: 'DELETE' }),

  addResume: (id: string, data: { name: string; url?: string; isTailored?: boolean }) =>
    request<{ job: Job }>(`/jobs/${id}/resumes`, { method: 'POST', body: body(data) }),
  linkLibraryResume: (id: string, resumeId: string, isTailored = false) =>
    request<{ job: Job }>(`/jobs/${id}/resumes/link`, {
      method: 'POST',
      body: body({ resumeId, isTailored }),
    }),
  deleteJobResume: (id: string, resumeId: string) =>
    request<{ job: Job }>(`/jobs/${id}/resumes/${resumeId}`, { method: 'DELETE' }),

  linkContact: (id: string, contactId: string) =>
    request<{ job: Job }>(`/jobs/${id}/contacts`, { method: 'POST', body: body({ contactId }) }),
  unlinkContact: (id: string, contactId: string) =>
    request<{ job: Job }>(`/jobs/${id}/contacts/${contactId}`, { method: 'DELETE' }),
  connectCompany: (id: string, companyId: string) =>
    request<{ job: Job }>(`/jobs/${id}/company`, { method: 'PUT', body: body({ companyId }) }),
  disconnectCompany: (id: string) =>
    request<{ job: Job }>(`/jobs/${id}/company`, { method: 'DELETE' }),

  listContacts: (params: { search?: string; groupBy?: string } = {}) => {
    const query = new URLSearchParams(
      Object.entries(params).filter(([, value]) => Boolean(value)) as [string, string][],
    ).toString();
    return request<{ contacts: Contact[] }>(`/contacts${query ? `?${query}` : ''}`);
  },
  getContact: (id: string) => request<{ contact: Contact }>(`/contacts/${id}`),
  createContact: (data: Partial<Contact>) =>
    request<{ contact: Contact }>('/contacts', { method: 'POST', body: body(data) }),
  updateContact: (id: string, data: Partial<Contact>) =>
    request<{ contact: Contact }>(`/contacts/${id}`, { method: 'PATCH', body: body(data) }),
  deleteContact: (id: string) => request<void>(`/contacts/${id}`, { method: 'DELETE' }),

  listCompanies: (params: { search?: string } = {}) => {
    const query = new URLSearchParams(
      Object.entries(params).filter(([, value]) => Boolean(value)) as [string, string][],
    ).toString();
    return request<{ companies: Company[] }>(`/companies${query ? `?${query}` : ''}`);
  },
  createCompany: (data: Partial<Company>) =>
    request<{ company: Company }>('/companies', { method: 'POST', body: body(data) }),
  updateCompany: (id: string, data: Partial<Company>) =>
    request<{ company: Company }>(`/companies/${id}`, { method: 'PATCH', body: body(data) }),
  deleteCompany: (id: string) => request<void>(`/companies/${id}`, { method: 'DELETE' }),

  listCompanyTracks: () => request<{ tracks: CompanyTrack[] }>('/company-tracks'),
  createCompanyTrack: (data: { name?: string; website?: string; url?: string; pageTitle?: string }) =>
    request<{ track: CompanyTrack }>('/company-tracks', { method: 'POST', body: body(data) }),
  updateCompanyTrack: (id: string, data: { note: string }) =>
    request<{ track: CompanyTrack }>(`/company-tracks/${id}`, { method: 'PATCH', body: body(data) }),
  viewCompanyTrackCommits: (id: string) =>
    request<{ track: CompanyTrack }>(`/company-tracks/${id}/view`, { method: 'POST' }),
  deleteCompanyTrack: (id: string) => request<void>(`/company-tracks/${id}`, { method: 'DELETE' }),

  listResumes: () => request<{ resumes: ResumeFile[] }>('/resumes'),
  updateResume: (id: string, profileName: string) =>
    request<{ resume: ResumeFile }>(`/resumes/${id}`, {
      method: 'PATCH',
      body: body({ profileName }),
    }),
  uploadResume: async (file: File, profileName?: string) => {
    const token = tokenStore.get();
    const form = new FormData();
    form.append('file', file);
    if (profileName?.trim()) form.append('profileName', profileName.trim());
    const response = await fetch(`${API_URL}/resumes`, {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new ApiError(response.status, payload?.error || 'Upload failed');
    }
    return payload as { resume: ResumeFile };
  },
  deleteResume: (id: string) => request<void>(`/resumes/${id}`, { method: 'DELETE' }),

  listExtensions: () => request<{ extensions: ExtensionRelease[] }>('/extensions'),
  updateExtensionVersion: (key: string, version: string) =>
    request<{ extension: ExtensionRelease }>(`/extensions/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: body({ version }),
    }),
  listApplicationSubmitters: () => request<{ submitters: ApplicationSubmitter[] }>('/application-submitters'),
  createApplicationSubmitter: (data: { email: string; password: string; name?: string }) =>
    request<{ submitter: ApplicationSubmitter }>('/application-submitters', {
      method: 'POST',
      body: body(data),
    }),
  deleteApplicationSubmitter: (id: string) =>
    request<void>(`/application-submitters/${id}`, { method: 'DELETE' }),
  listTrackedApplications: (from: string, to: string, submitterId = '') => {
    const query = new URLSearchParams({ from, to });
    if (submitterId) query.set('submitterId', submitterId);
    return request<{ applications: TrackedApplication[] }>(`/applications?${query.toString()}`);
  },
  deleteTrackedApplication: (id: string) => request<void>(`/applications/${id}`, { method: 'DELETE' }),
  watchTrackedApplications: async (
    signal: AbortSignal,
    handlers: { onOpen?: () => void; onUpdate: () => void; onPresence?: () => void },
  ) => {
    const token = tokenStore.get();
    const response = await fetch(`${API_URL}/applications/live`, {
      headers: {
        Accept: 'text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      signal,
    });
    if (!response.ok || !response.body) {
      throw new ApiError(response.status, 'Live updates are unavailable');
    }
    handlers.onOpen?.();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const chunks = buffer.split('\n\n');
      buffer = chunks.pop() || '';
      for (const chunk of chunks) {
        if (chunk.includes('event: update')) handlers.onUpdate();
        if (chunk.includes('event: presence')) handlers.onPresence?.();
      }
    }
    throw new ApiError(0, 'Live updates stopped');
  },

  listTemplates: () => request<{ templates: EmailTemplate[] }>('/templates'),
  createTemplate: (data: Partial<EmailTemplate>) =>
    request<{ template: EmailTemplate }>('/templates', { method: 'POST', body: body(data) }),
  updateTemplate: (id: string, data: Partial<EmailTemplate>) =>
    request<{ template: EmailTemplate }>(`/templates/${id}`, {
      method: 'PATCH',
      body: body(data),
    }),
  deleteTemplate: (id: string) => request<void>(`/templates/${id}`, { method: 'DELETE' }),
};

export async function downloadInterviewAttachment(
  jobId: string,
  interviewId: string,
  attachmentId: string,
  filename: string,
) {
  const token = tokenStore.get();
  const response = await fetch(
    `${API_URL}/jobs/${jobId}/interviews/${interviewId}/attachments/${attachmentId}/file`,
    { headers: token ? { Authorization: `Bearer ${token}` } : {} },
  );
  if (!response.ok) throw new ApiError(response.status, 'Could not download that attachment');

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export async function downloadJobAttachment(jobId: string, attachmentId: string, filename: string) {
  const token = tokenStore.get();
  const response = await fetch(`${API_URL}/jobs/${jobId}/attachments/${attachmentId}/file`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new ApiError(response.status, 'Could not download that attachment');

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export async function downloadResume(id: string, filename: string) {
  const token = tokenStore.get();
  const response = await fetch(`${API_URL}/resumes/${id}/file`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new ApiError(response.status, 'Could not download that resume');

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

function filenameFrom(response: Response, fallback: string) {
  const header = response.headers.get('content-disposition') || '';
  const match = /filename="([^"]+)"/.exec(header);
  return match?.[1] || fallback;
}

async function saveResponseFile(response: Response, fallback: string) {
  if (!response.ok) {
    const isJson = response.headers.get('content-type')?.includes('application/json');
    const payload = isJson ? await response.json() : await response.text();
    const message = typeof payload === 'string' ? payload : payload?.error || 'Could not download that file';
    throw new ApiError(response.status, message);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filenameFrom(response, fallback);
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export function jobArchiveName(job: { companyName?: string; title?: string }) {
  const name = `${job.companyName || 'Company'} - ${job.title || 'Job'}`
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return `${name || 'job'}.zip`;
}

/** One job: description plus every interview conversation. */
export async function downloadJobArchive(jobId: string, fallbackName: string) {
  const token = tokenStore.get();
  const response = await fetch(`${API_URL}/jobs/${jobId}/archive`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  await saveResponseFile(response, fallbackName);
}

/** Selected interviews. A job id without an interview id includes that job's description only. */
export async function downloadJobsArchive(
  items: Array<{ jobId: string; interviewId?: string }>,
  fallbackName = 'jobs.zip',
) {
  const token = tokenStore.get();
  const response = await fetch(`${API_URL}/jobs/archive`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ items }),
  });
  await saveResponseFile(response, fallbackName);
}

/** Streams a CSV export through the authenticated endpoint and saves it. */
export async function downloadExport(resource: 'jobs' | 'contacts' | 'companies') {
  const token = tokenStore.get();
  const response = await fetch(`${API_URL}/${resource}/export`, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  if (!response.ok) throw new ApiError(response.status, 'Export failed');

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `${resource}.csv`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
