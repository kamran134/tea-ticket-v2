export interface DashboardData {
  revision: string;
  now: number;
  daily: { date: string; revenue: number }[];
  events: {
    id: string;
    name: string;
    date: string | null;
    start: number;
    capacity: number;
    paid: number;
    staff: number;
    revenue: number;
    todayPaid: number;
    todayRevenue: number;
    hourPaid: number;
    hourRevenue: number;
    held: number;
    confirmed: number;
    checkedIn: number;
    changes: [number, number][];
  }[];
}

import type {
  AdmissionSettings,
  Ticket,
  PublicTicket,
  Venue,
  Zone,
  Seat,
  ZoneTable,
  RegisterResult,
  ApiResponse,
  Currency,
  TicketStatus,
  GridLayout,
  GridTemplate,
  GridTemplateSummary,
  GridTemplateZoneSlot,
  CartItem,
  PromoCode,
  PromoCodeInput,
  PromoQuote,
  CreatePaymentResult,
  PaymentStatusResult,
  PaymentIssue,
  TicketEmailDelivery,
  TicketEvent,
  TicketPaymentReview,
  AdminRole,
  AdminUser,
  AuditLogPage,
  LogEntry,
  CurrentAdmin,
  PermissionGroup,
  CheckinPass,
  CheckinSession,
  CheckinStats,
} from '../types';
import type { MetaAttribution } from '../lib/analytics';
import { CHECKIN_PASS_HEADER, getStoredPass } from '../lib/scannerPass';

const API_URL = (import.meta.env.VITE_API_URL as string | undefined) ?? '';

function entryHeaders(): Record<string, string> {
  try {
    const host = document.referrer && new URL(document.referrer).hostname;
    const source = new URLSearchParams(location.search).get('utm_source')?.toLowerCase();
    const channel = ['telegram', 'instagram', 'facebook', 'whatsapp', 'google'].find(name =>
      source === name || host === name + '.com' || host.endsWith('.' + name + '.com') ||
      (name === 'telegram' && (host === 't.me' || host.endsWith('.telegram.org') || source === 'tg')));
    if (channel) return { 'X-Entry-Source': channel };
  } catch { /* Referrer may be unavailable. */ }
  return {};
}
const entry = entryHeaders();

export function reportPayment(paymentId: string, token: string,
  event: 'redirect' | 'redirectError' | 'returned' | 'pollError' | 'timeout' | 'confirmed') {
  void fetch(API_URL + '/api/payments/diagnostic', {
    method: 'POST', keepalive: true, referrerPolicy: 'no-referrer',
    headers: { 'Content-Type': 'application/json', ...entry },
    body: JSON.stringify({ paymentId, token, event }),
  }).catch(() => { /* Navigation must work even if reporting is blocked. */ });
}

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function readError(json: ApiResponse<unknown>): { code: string; message: string } {
  const e = json.error;
  if (typeof e === 'string') return { code: e, message: e };
  if (e && typeof e === 'object') {
    return { code: e.code || 'UNKNOWN', message: e.message || 'Unknown error' };
  }
  return { code: 'UNKNOWN', message: 'Unknown error' };
}

function throwApiError(json: ApiResponse<unknown>, fallback: string): never {
  const err = readError(json.success === false ? json : { success: false, error: fallback });
  throw new ApiError(err.code, err.message || fallback);
}

function clearExpiredAdminSession(path: string): void {
  if (path.includes('/api/auth/login')) return;
  localStorage.removeItem('admin_token');
  const page = window.location.pathname;
  if (page.startsWith('/manage') || page.startsWith('/admin')) {
    window.location.reload();
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  // A dead door-staff link is the scanner's to report; it says nothing about an admin session.
  const usesPass = Boolean((options?.headers as Record<string, string> | undefined)?.[CHECKIN_PASS_HEADER]);
  if (res.status === 401 && !usesPass) {
    clearExpiredAdminSession(path);
  }
  const json: ApiResponse<T> = await res.json();
  if (!json.success || json.data === undefined) {
    const err = readError(json);
    throw new ApiError(err.code, err.message);
  }
  return json.data;
}

export function adminRequest<T>(path: string, method = 'GET', body?: unknown) {
  return request<T>('/api/' + path, { method, headers: authHeaders(), body: JSON.stringify(body) });
}

export async function downloadGuests(path: string, body: unknown, admin = false) {
  const response = await fetch(API_URL + '/api/guests/' + path, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(admin ? authHeaders() : {}) },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error('Ссылка недействительна или срок её действия истёк');
  const blob = await response.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  const encoded = response.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  link.download = encoded ? decodeURIComponent(encoded) : 'guests.' + (blob.type.includes('pdf') ? 'pdf' : 'xlsx');
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60000);
}

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem('admin_token');
  return token ? { Authorization: `Bearer ${token}` } : {};
}

/** The scanner works either from a door-staff link or from an admin login; the link wins. */
function checkinHeaders(): Record<string, string> {
  const pass = getStoredPass();
  return pass ? { [CHECKIN_PASS_HEADER]: pass } : authHeaders();
}

export function giftPdfUrl(token: string) {
  return API_URL + '/api/gifts/pdf/' + encodeURIComponent(token);
}

export function gifts<T>(path = '', body?: unknown) {
  return request<T>('/api/gifts' + path, {
    headers: path.startsWith('/admin') ? authHeaders() : {},
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  });
}

export const api = {
  async login(email: string, password: string): Promise<{ token: string; user: CurrentAdmin }> {
    return request('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },

  async me(): Promise<CurrentAdmin> {
    return request('/api/auth/me', { headers: authHeaders() });
  },

  async logout(): Promise<{ loggedOut: boolean }> {
    return request('/api/auth/logout', { method: 'POST', headers: authHeaders() });
  },

  async changeOwnPassword(currentPassword: string, newPassword: string): Promise<{ token: string }> {
    return request('/api/auth/change-password', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ currentPassword, newPassword }),
    });
  },

  async getPermissionCatalog(): Promise<PermissionGroup[]> {
    return request('/api/permissions', { headers: authHeaders() });
  },

  async getAdminUsers(): Promise<AdminUser[]> {
    return request('/api/admin-users', { headers: authHeaders() });
  },

  async createAdminUser(data: {
    email: string;
    name: string;
    password: string;
    roleId: string;
  }): Promise<AdminUser> {
    return request('/api/admin-users', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(data),
    });
  },

  async updateAdminUser(
    id: string,
    data: { email?: string; name?: string; roleId?: string; active?: boolean },
  ): Promise<AdminUser> {
    return request(`/api/admin-users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify(data),
    });
  },

  async resetAdminUserPassword(id: string, password: string): Promise<{ updated: boolean }> {
    return request(`/api/admin-users/${encodeURIComponent(id)}/password`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ password }),
    });
  },

  async deleteAdminUser(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/admin-users/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
  },

  async getRoles(): Promise<AdminRole[]> {
    return request('/api/roles', { headers: authHeaders() });
  },

  async createRole(data: {
    name: string;
    description?: string | null;
    permissions: string[];
  }): Promise<AdminRole> {
    return request('/api/roles', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(data),
    });
  },

  async updateRole(
    id: string,
    data: { name?: string; description?: string | null; permissions?: string[] },
  ): Promise<AdminRole> {
    return request(`/api/roles/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify(data),
    });
  },

  async deleteRole(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/roles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
  },

  async getLogs(filters: { from: string; to: string; category: string; search: string; venue?: string; related?: string },
    cursor?: { time: string; key: string }, limit = 50): Promise<{ entries: LogEntry[]; more: boolean }> {
    return request('/api/audit-log/events', {
      method: 'POST', headers: authHeaders(),
      body: JSON.stringify({ ...filters, before: cursor?.time, key: cursor?.key, limit }),
    });
  },

  async getAuditLog(opts: { limit?: number; offset?: number; action?: string } = {}): Promise<AuditLogPage> {
    const params = new URLSearchParams();
    if (opts.limit) params.set('limit', String(opts.limit));
    if (opts.offset) params.set('offset', String(opts.offset));
    if (opts.action) params.set('action', opts.action);
    const qs = params.toString();
    return request(`/api/audit-log${qs ? `?${qs}` : ''}`, { headers: authHeaders() });
  },

  async getVenues(opts: { all?: boolean; upcoming?: boolean } = {}): Promise<Venue[]> {
    const params = new URLSearchParams();
    if (opts.all) params.set('all', 'true');
    if (opts.upcoming) params.set('upcoming', 'true');
    const qs = params.toString();
    // all=true is admin-only server-side now; harmless no-op header otherwise.
    return request(`/api/venues${qs ? `?${qs}` : ''}`, { headers: authHeaders() });
  },

  async getVenueBySlug(slug: string): Promise<Venue> {
    return request(`/api/venues/by-slug/${encodeURIComponent(slug)}`);
  },

  async checkSlugAvailable(slug: string, excludeId?: string): Promise<{ slug: string; available: boolean }> {
    const params = new URLSearchParams({ slug });
    if (excludeId) params.set('excludeId', excludeId);
    return request(`/api/venues/slug-available?${params.toString()}`, {
      headers: authHeaders(),
    });
  },

  async toggleVenue(id: string, active: boolean): Promise<Venue> {
    return request(`/api/venues/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ active }),
    });
  },

  async updateVenue(id: string, data: {
    name?: string;
    /** Null clears the date of an announced (SOON) event. */
    date?: string | null;
    soon?: boolean;
    salesDisabled?: boolean;
    generalAdmission?: boolean;
    admission?: AdmissionSettings;
    description?: string | null;
    descriptionAz?: string | null;
    descriptionEn?: string | null;
    ageRating?: string | null;
    venueName?: string | null;
    venueAddress?: string | null;
    contacts?: Venue['contacts'];
  }): Promise<Venue> {
    return request(`/api/venues/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify(data),
    });
  },

  async uploadFloorPlan(id: string, file: File): Promise<Venue> {
    const formData = new FormData();
    formData.append('floorPlan', file);
    const res = await fetch(`${API_URL}/api/venues/${encodeURIComponent(id)}/upload-floor-plan`, {
      method: 'POST',
      headers: authHeaders(),
      body: formData,
    });
    const json: ApiResponse<Venue> = await res.json();
    if (!json.success || !json.data) throwApiError(json, 'Upload failed');
    return json.data;
  },

  async clearFloorPlan(id: string): Promise<Venue> {
    return request(`/api/venues/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ floorPlanImage: null }),
    });
  },

  async uploadPoster(id: string, file: File): Promise<Venue> {
    const formData = new FormData();
    formData.append('poster', file);
    const res = await fetch(`${API_URL}/api/venues/${encodeURIComponent(id)}/upload-poster`, {
      method: 'POST',
      headers: authHeaders(),
      body: formData,
    });
    const json: ApiResponse<Venue> = await res.json();
    if (!json.success || !json.data) throwApiError(json, 'Upload failed');
    return json.data;
  },

  async updateVenueSlug(id: string, slug: string): Promise<Venue> {
    return request(`/api/venues/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ slug }),
    });
  },

  async getZones(venueId: string): Promise<Zone[]> {
    return request(`/api/zones?venueId=${encodeURIComponent(venueId)}`);
  },

  async getTicket(id: string): Promise<{
    ticket: PublicTicket;
    members: PublicTicket[] | null;
    currency: Currency;
    emailDelivery: TicketEmailDelivery | null;
    event: TicketEvent | null;
    paymentReview?: TicketPaymentReview | null;
  }> {
    return request(`/api/tickets/${encodeURIComponent(id)}`);
  },

  /** Direct download link for the PDF ticket (served only while a guest is confirmed). */
  ticketPdfUrl(id: string): string {
    return `${API_URL}/api/tickets/${encodeURIComponent(id)}/pdf`;
  },

  async getTicketGroup(groupId: string): Promise<{
    ticket: PublicTicket;
    members: PublicTicket[];
    currency: Currency;
    emailDelivery: TicketEmailDelivery | null;
    event: TicketEvent | null;
    paymentReview?: TicketPaymentReview | null;
  }> {
    return request(`/api/tickets/group/${encodeURIComponent(groupId)}`);
  },

  async register(payload: {
    name: string;
    phone: string;
    email: string;
    venueId: string;
    items: CartItem[];
    guestNames?: string[];
    promoCode?: string;
    deposits?: Record<string, string>;
  }, giftId?: string): Promise<RegisterResult> {
    return request(giftId ? '/api/tickets/gift/' + encodeURIComponent(giftId) + '/register' : '/api/tickets/register', {
      headers: giftId ? authHeaders() : entry,
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async quotePromo(payload: {
    venueId: string;
    code: string;
    items: CartItem[];
  }): Promise<PromoQuote> {
    return request('/api/promo-codes/quote', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  async getPromoCodes(venueId: string | null): Promise<PromoCode[]> {
    const query = venueId == null
      ? 'scope=global'
      : `venueId=${encodeURIComponent(venueId)}`;
    return request(`/api/promo-codes?${query}`, {
      headers: authHeaders(),
    });
  },

  async createPromoCode(payload: PromoCodeInput): Promise<PromoCode> {
    return request('/api/promo-codes', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
  },

  async updatePromoCode(id: string, payload: Partial<PromoCodeInput>): Promise<PromoCode> {
    return request(`/api/promo-codes/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
  },

  async deletePromoCode(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/promo-codes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
  },

  async createPayment(ticketId: string, attribution?: MetaAttribution): Promise<CreatePaymentResult> {
    return request('/api/payments', {
      headers: entry,
      method: 'POST',
      body: JSON.stringify({ ticketId, ...(attribution && { attribution }) }),
    });
  },

  async getPaymentStatus(paymentId: string, returnToken: string): Promise<PaymentStatusResult> {
    return request(
      `/api/payments/${encodeURIComponent(paymentId)}/status?token=${encodeURIComponent(returnToken)}`,
    );
  },

  async getPaymentIssues(): Promise<PaymentIssue[]> {
    return request('/api/payments/issues', { headers: authHeaders() });
  },

  async refundReviewPayment(
    paymentId: string,
  ): Promise<{ amount: string; partial: boolean; ticketIds: string[] }> {
    return request(`/api/payments/${encodeURIComponent(paymentId)}/refund`, {
      method: 'POST',
      headers: authHeaders(),
    });
  },

  // Receipts are no longer plain static files — this hits the authenticated
  // GET /:id/receipt route and hands back the raw bytes for the caller to
  // open as a blob URL, since a plain <a href> can't carry an auth header.
  async getReceiptBlob(id: string): Promise<Blob> {
    const res = await fetch(`${API_URL}/api/tickets/${encodeURIComponent(id)}/receipt`, {
      headers: authHeaders(),
    });
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as ApiResponse<never> | null;
      throwApiError(json ?? { success: false, error: 'Failed to load receipt' }, 'Failed to load receipt');
    }
    return res.blob();
  },

  async checkin(id: string): Promise<Ticket> {
    return request(`/api/tickets/${encodeURIComponent(id)}/checkin`, {
      method: 'POST',
      headers: checkinHeaders(),
    });
  },

  async checkinSession(): Promise<CheckinSession> {
    return request('/api/checkin/session', { headers: checkinHeaders() });
  },

  async checkinStats(venueId: string): Promise<CheckinStats> {
    return request(`/api/checkin/stats?venueId=${encodeURIComponent(venueId)}`, { headers: checkinHeaders() });
  },

  async getCheckinPasses(venueId: string): Promise<CheckinPass[]> {
    return request(`/api/venues/${encodeURIComponent(venueId)}/checkin-passes`, { headers: authHeaders() });
  },

  async createCheckinPass(venueId: string, label: string): Promise<{ pass: CheckinPass; secret: string }> {
    return request(`/api/venues/${encodeURIComponent(venueId)}/checkin-passes`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ label: label.trim() || undefined }),
    });
  },

  async revokeCheckinPass(venueId: string, passId: string): Promise<CheckinPass> {
    return request(
      `/api/venues/${encodeURIComponent(venueId)}/checkin-passes/${encodeURIComponent(passId)}`,
      { method: 'DELETE', headers: authHeaders() },
    );
  },

  async checkinGroup(
    groupId: string,
    personIds: string[],
  ): Promise<{ groupId: string; members: Ticket[] }> {
    return request(`/api/tickets/group/${encodeURIComponent(groupId)}/checkin`, {
      method: 'POST',
      headers: checkinHeaders(),
      body: JSON.stringify({ personIds }),
    });
  },

  async getDashboard(signal: AbortSignal): Promise<DashboardData> {
    return request('/api/tickets/stats/dashboard', { headers: authHeaders(), signal });
  },

  async waitForDashboard(revision: string, signal: AbortSignal): Promise<boolean> {
    return request('/api/tickets/stats/changes?revision=' + encodeURIComponent(revision), {
      headers: authHeaders(), signal,
    });
  },

  async getTickets(venueId?: string, status?: TicketStatus): Promise<Ticket[]> {
    const params = new URLSearchParams();
    if (venueId) params.set('venueId', venueId);
    if (status) params.set('status', status);
    return request(`/api/tickets?${params.toString()}`, { headers: authHeaders() });
  },

  async updateTicketStatus(id: string, status: 'CONFIRMED' | 'REJECTED'): Promise<Ticket> {
    return request(`/api/tickets/${encodeURIComponent(id)}/status`, {
      method: 'PATCH',
      headers: authHeaders(),
      body: JSON.stringify({ status }),
    });
  },

  async refundTickets(
    id: string,
    ticketIds: string[],
    /** Set only after the admin confirmed refunding guests who already came in. */
    allowCheckedIn = false,
  ): Promise<{ amount: string; partial: boolean; ticketIds: string[] }> {
    return request(`/api/tickets/${encodeURIComponent(id)}/refund`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ ticketIds, allowCheckedIn }),
    });
  },

  async createVenue(data: {
    active?: boolean;
    name: string;
    /** Omitted for an announced (SOON) event. */
    date?: string;
    soon?: boolean;
    salesDisabled?: boolean;
    generalAdmission?: boolean;
    admission?: AdmissionSettings;
    slug?: string;
    description?: string | null;
    descriptionAz?: string | null;
    descriptionEn?: string | null;
    ageRating?: string | null;
    venueName?: string | null;
    venueAddress?: string | null;
    contacts?: Venue['contacts'];
  }): Promise<Venue> {
    const ageRating = data.ageRating?.trim() || null;
    return request('/api/venues', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        name: data.name,
        active: data.active,
        ...(data.date !== undefined && { date: data.date }),
        soon: data.soon === true,
        salesDisabled: data.salesDisabled === true,
        generalAdmission: data.generalAdmission === true,
        ...(data.admission && { admission: data.admission }),
        ...(data.slug && { slug: data.slug }),
        description: data.description ?? null,
        descriptionAz: data.descriptionAz ?? null,
        descriptionEn: data.descriptionEn ?? null,
        ...(ageRating ? { ageRating } : {}),
        venueName: data.venueName ?? null,
        venueAddress: data.venueAddress ?? null,
        contacts: data.contacts,
      }),
    });
  },

  async createZone(data: Omit<Zone, 'id' | 'available'>): Promise<Zone> {
    return request('/api/zones', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(data),
    });
  },

  async updateZone(
    id: string,
    data: Partial<Omit<Zone, 'id' | 'venueId' | 'available'>>,
  ): Promise<Zone> {
    return request(`/api/zones/${encodeURIComponent(id)}`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify(data),
    });
  },

  async deleteZone(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/zones/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
  },

  async getSeats(zoneId: string): Promise<Seat[]> {
    return request(`/api/zones/${encodeURIComponent(zoneId)}/seats`);
  },

  async getTables(zoneId: string): Promise<ZoneTable[]> {
    return request(`/api/zones/${encodeURIComponent(zoneId)}/tables`);
  },

  // Seats+tables for every zone of the venue in one call — used by the grid
  // map instead of one getSeats/getTables request per zone.
  async getGridData(venueId: string): Promise<{ seats: Seat[]; tables: ZoneTable[] }> {
    return request(`/api/venues/${encodeURIComponent(venueId)}/grid-data`);
  },

  async saveGridLayout(venueId: string, layout: GridLayout & {
    tableNumbers?: { zoneId: string; row: number; col: number; number: number }[];
  }): Promise<{ venue: Venue; zones: Zone[] }> {
    return request(`/api/venues/${encodeURIComponent(venueId)}/grid-layout`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify(layout),
    });
  },

  async getGridTemplates(): Promise<GridTemplateSummary[]> {
    return request('/api/grid-templates', { headers: authHeaders() });
  },

  async getGridTemplate(id: string): Promise<GridTemplate> {
    return request(`/api/grid-templates/${encodeURIComponent(id)}`, { headers: authHeaders() });
  },

  async saveGridTemplate(payload: {
    name: string;
    rows: number;
    cols: number;
    cells: GridLayout['cells'];
    zones: GridTemplateZoneSlot[];
  }): Promise<GridTemplate> {
    return request('/api/grid-templates', {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(payload),
    });
  },

  async deleteGridTemplate(id: string): Promise<{ deleted: boolean }> {
    return request(`/api/grid-templates/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: authHeaders(),
    });
  },

  async getInboundEmailUnreadCount(): Promise<{ unreadCount: number }> {
    return request('/api/inbound-emails/unread-count', { headers: authHeaders() });
  },

  async markAllInboundEmailsRead(): Promise<{ markedCount: number }> {
    return request('/api/inbound-emails/mark-all-read', {
      method: 'POST',
      headers: authHeaders(),
    });
  },
};
