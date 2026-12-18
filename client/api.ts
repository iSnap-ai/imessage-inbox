'use client';
import type {
  ApiErrorBody,
  AppInfo,
  AttachmentStatusView,
  AttentionEntry,
  CardInput,
  ChatView,
  Effect,
  LineConfigView,
  LineHealthView,
  LineReportView,
  LineView,
  LiveStatus,
  LookupView,
  MessageView,
  Page,
  Participant,
  QueuePage,
  QuotaView,
  ScorePoint,
  TapbackType,
} from '@/lib/view';

/**
 * Fetch wrappers for the app's own /api routes. The browser never talks to
 * iSnap and never holds a key. Every failure becomes an ApiFailure carrying
 * the code, status, trace and request ids (never iSnap's message).
 */
export type ApiError = ApiErrorBody['error'];

export class ApiFailure extends Error {
  constructor(readonly error: ApiError) {
    super(error.code);
    this.name = 'ApiFailure';
  }
}

export const connectionFailure = (code = 'network_error'): ApiError => ({
  status: 0,
  code,
  kind: 'connection',
  trace_id: null,
  request_id: null,
  retry_after: null,
  issues: [],
});

async function call<T>(method: string, url: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      credentials: 'same-origin',
      headers: body !== undefined && !(body instanceof FormData) ? { 'content-type': 'application/json' } : undefined,
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
  } catch {
    throw new ApiFailure(connectionFailure());
  }
  const data = (await res.json().catch(() => null)) as (T & Partial<ApiErrorBody>) | null;
  if (res.status === 401 && data?.error?.code === 'not_signed_in' && typeof window !== 'undefined') {
    window.location.replace(`/login?next=${encodeURIComponent(window.location.pathname)}`);
  }
  if (!res.ok) throw new ApiFailure(data?.error ?? { ...connectionFailure(`http_${res.status}`), status: res.status, kind: 'app' });
  return data as T;
}

export interface SendBody {
  key: string;
  chat_id?: string;
  line_id?: string;
  to?: string;
  body?: string;
  attachments?: string[];
  reply_to_message_id?: string;
  effect?: Effect;
  use_typing_indicator?: boolean;
  ignore_quiet_hours?: boolean;
  priority?: boolean;
  cancel_on_reply?: boolean;
  contact_origin?: 'inbound' | 'opted_in' | 'cold';
}

export const api = {
  app: () => call<{ app: AppInfo; lines: LineView[]; status: LiveStatus }>('GET', '/api/app'),
  chats: (q: { line?: string | null; filter?: string; cursor?: string | null; search?: string }) =>
    q.search
      ? call<Page<ChatView>>('POST', '/api/chats', q)
      : call<Page<ChatView>>('GET', `/api/chats?${new URLSearchParams(Object.entries({ line: q.line ?? '', filter: q.filter ?? 'all', cursor: q.cursor ?? '' }).filter(([, v]) => v))}`),
  chat: (id: string) => call<ChatView>('GET', `/api/chats/${id}`),
  thread: (id: string, before?: string | null) => call<{ items: MessageView[]; has_more: boolean }>('GET', `/api/chats/${id}/messages${before ? `?before=${encodeURIComponent(before)}` : ''}`),
  open: (id: string, manual = false) => call<{ marked: boolean; refused: string | null; here_only: boolean }>('POST', `/api/chats/${id}/read`, { manual }),
  markUnread: (id: string) => call<ChatView>('DELETE', `/api/chats/${id}/read`),
  typing: (id: string, on: boolean) => call<{ sent: boolean }>(on ? 'POST' : 'DELETE', `/api/chats/${id}/typing`),
  participants: (id: string) => call<Participant[]>('GET', `/api/chats/${id}/participants`),
  shareCard: (id: string, key: string, card: CardInput) => call<{ messageId: string }>('POST', `/api/chats/${id}/contact-card`, { key, card }),
  send: (body: SendBody) => call<{ message: MessageView; chat_id: string | null }>('POST', '/api/messages', body),
  refresh: (id: string) => call<MessageView>('GET', `/api/messages/${id}`),
  cancel: (id: string) => call<MessageView>('DELETE', `/api/messages/${id}`),
  react: (id: string, type: TapbackType) => call<object>('POST', `/api/messages/${id}/reactions`, { type }),
  unreact: (id: string) => call<{ removed?: boolean }>('DELETE', `/api/messages/${id}/reactions`),
  lookup: (handle: string, lineId?: string) => call<LookupView>('POST', '/api/lookup', { handle, line_id: lineId }),
  upload: (file: File) => {
    const form = new FormData();
    form.set('file', file);
    return call<{ attachmentId: string; warnings: string[] }>('POST', '/api/attachments', form);
  },
  attachment: (id: string) => call<AttachmentStatusView>('GET', `/api/attachments/${id}`),
  lines: () => call<LineView[]>('GET', '/api/lines'),
  patchLine: (id: string, patch: { owned_since?: string | null; label?: string | null }) => call<LineView>('PATCH', `/api/lines/${id}`, patch),
  lineHealth: (id: string) => call<LineHealthView>('GET', `/api/lines/${id}/health`),
  lineQuota: (id: string) => call<QuotaView>('GET', `/api/lines/${id}/quota`),
  lineQueue: (id: string, status?: 'queued' | 'scheduled') => call<QueuePage>('GET', `/api/lines/${id}/queue${status ? `?status=${status}` : ''}`),
  lineConfig: (id: string) => call<LineConfigView>('GET', `/api/lines/${id}/config`),
  lineReport: (id: string) => call<LineReportView>('GET', `/api/lines/${id}/report`),
  lineScore: (id: string) => call<ScorePoint[]>('GET', `/api/lines/${id}/score`),
  attention: () => call<AttentionEntry[]>('GET', '/api/attention'),
  status: (fleet = false) =>
    call<{ connection: LiveStatus; api: { status: string; version: string | null }; fleet: Record<string, number | null> | null }>('GET', `/api/status${fleet ? '?fleet=1' : ''}`),
  search: (terms: string) => call<MessageView[]>('POST', '/api/search', { terms }),
  webhooks: () =>
    call<{
      mode: string;
      subscriptions: {
        id: string;
        url: string;
        events: string[];
        active: boolean;
        failure_count: number | null;
        last_success_at: string | null;
        last_failure_at: string | null;
        failed: { id: string; event_type: string | null; status: string; response_status: number | null; attempt_number: number; created_at: string; next_retry_at: string | null }[];
      }[];
    }>('GET', '/api/settings/webhooks'),
  webhookAction: (body: { action: 'replay' | 'activate' | 'reconcile'; id?: string; delivery_id?: string }) => call<{ ok: true }>('POST', '/api/settings/webhooks', body),
  login: (password: string) => call<{ ok: true }>('POST', '/api/login', { password }),
  /** Asked once after signing in: false when the browser kept no session cookie. Any other failure is for the next page to show. */
  keptSession: () => fetch('/api/app', { credentials: 'same-origin' }).then((res) => res.status !== 401, () => true),
  logout: () => call<{ ok: true }>('POST', '/api/logout'),
  demo: (body: { action: 'reset' | 'inbound'; chat_id?: string }) => call<unknown>('POST', '/api/demo', body),
};
