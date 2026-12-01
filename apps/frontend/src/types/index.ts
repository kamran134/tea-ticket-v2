export type TicketStatus = 'BOOKED' | 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'EXPIRED' | 'REFUNDED';

export type Currency = '₼';

export { formatPrice } from '../i18n/format';

export type GridCellState = 'empty' | 'blocked' | 'stage' | string;

export interface GridLayout {
  rows: number;
  cols: number;
  cells: GridCellState[][];
}

export interface GridTemplateZoneSlot {
  slotId: string;
  name: string;
  color: string | null;
  type: ZoneType;
  /** Omitted only on templates saved before prices were stored. */
  price?: number;
  capacity?: number;
  tableChairs?: number;
  tableShape?: TableShape;
}

export interface GridTemplateSummary {
  id: string;
  name: string;
  rows: number;
  cols: number;
  zoneCount: number;
  createdAt: string;
}

export interface GridTemplate extends GridTemplateSummary {
  cells: GridCellState[][];
  zones: GridTemplateZoneSlot[];
}

export interface Venue {
  id: string;
  name: string;
  slug: string;
  /** Null for an announced (SOON) event that has no date yet. */
  date: string | null;
  soon: boolean;
  active: boolean;
  currency: Currency;
  floorPlanImage: string | null;
  posterImage: string | null;
  description: string | null;
  descriptionAz: string | null;
  descriptionEn: string | null;
  ageRating: string | null;
  /** Hall / club name and street address; the city is always Baku. */
  venueName: string | null;
  venueAddress: string | null;
  gridLayout: GridLayout | null;
  /** Link-based checkout (PAYMENT_PROVIDER=none). Public responses carry only the count. */
  maxTickets?: number;
  /** Admin responses only: the links themselves, index i pays for i+1 tickets. */
  paymentLinks?: string[];
  /** Decimal comes over JSON as a string. */
  linkTicketPrice?: string | null;
}

export type ZoneType = 'GENERAL' | 'SEATED' | 'TABLE';
export type TableShape = 'ROUND' | 'RECT' | 'SOFA';

export interface Zone {
  id: string;
  venueId: string;
  name: string;
  price: number;
  capacity: number;
  sortOrder: number;
  type: ZoneType;
  color: string | null;
  tableChairs: number | null;
  tableShape: TableShape | null;
  available?: number;
  totalCapacity?: number;
}

export interface Seat {
  id: string;
  zoneId: string;
  tableId?: string | null;
  number: number;
  row: number;
  sectionIndex: number;
  posInSection: number;
  occupied: boolean;
}

export interface ZoneTable {
  id: string;
  zoneId: string;
  number: number;
  shape: TableShape;
  chairCount: number;
  row: number | null;
  col: number | null;
  rows: number | null;
  cols: number | null;
  occupied: number;
  available: number;
  seats?: Seat[];
}

export type TicketEmailDeliveryStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'ACCEPTED'
  | 'DELIVERED'
  | 'BOUNCED'
  | 'COMPLAINED'
  | 'FAILED';

export interface TicketEmailDelivery {
  status: TicketEmailDeliveryStatus;
  recipient: string;
  acceptedAt: string | null;
  deliveredAt: string | null;
}

export interface Ticket {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  venueId: string;
  zoneId: string;
  zoneName: string;
  price: number;
  listPrice?: number | null;
  discountAmount?: number;
  promoCode?: string | null;
  receiptLink: string | null;
  status: TicketStatus;
  checkedIn: boolean;
  createdAt: string;
  bookedAt: string;
  expiresAt: string | null;
  groupId: string | null;
  seatId: string | null;
  tableId: string | null;
  seatNumber?: number | null;
  tableNumber?: number | null;
  emailDelivery?: TicketEmailDelivery | null;
}

/** The event a ticket belongs to, returned alongside the public ticket. */
export interface TicketEvent {
  name: string;
  slug: string;
  date: string;
}

export interface CreatePaymentResult {
  paymentId: string;
  redirectUrl: string;
  status: string;
  amount: string;
  expiresAt: string | null;
  returnToken: string;
}

export interface PaymentStatusResult {
  paymentId: string;
  status: string;
  amount: string;
  paidAt: string | null;
  failureCode: string | null;
  ticketStatus: TicketStatus | null;
  ticketsConfirmed: boolean;
}

export interface RegisterResult {
  id: string;
  groupId: string | null;
  totalPrice: number;
  discount?: number;
  promoCode?: string | null;
  expiresAt?: string;
}

export interface PaymentRequestResult {
  id: string;
  quantity: number;
  /** Decimal comes over JSON as a string. */
  amount: string;
  paymentUrl: string;
}

export interface PaymentRequestRow {
  id: string;
  venueId: string;
  /** Only on requests made before contacts stopped being collected. */
  name: string | null;
  phone: string | null;
  quantity: number;
  amount: string;
  createdAt: string;
  /** Set when the buyer ticked "I paid". Not a verified payment. */
  buyerConfirmedAt: string | null;
  /** Set the first time the buyer opened the payment link. */
  linkOpenedAt: string | null;
}

export type PromoDiscountType = 'PERCENT' | 'FIXED';

export interface PromoCode {
  id: string;
  venueId: string | null;
  code: string;
  type: PromoDiscountType;
  value: number;
  maxUses: number | null;
  usedCount: number;
  active: boolean;
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
}

export interface PromoQuote {
  code: string;
  type: PromoDiscountType;
  value: number;
  subtotal: number;
  discount: number;
  total: number;
  currency: string;
}

export interface PromoCodeInput {
  venueId: string | null;
  code: string;
  type: PromoDiscountType;
  value: number;
  maxUses: number | null;
  active: boolean;
  startsAt: string | null;
  endsAt: string | null;
}

// What GET /api/tickets/:id and /group/:groupId actually return — phone/email
// are omitted on public ticket URLs (AUDIT S5). Admin list keeps contacts.
export type PublicTicket = Omit<Ticket, 'phone' | 'email'> & {
  phone?: string;
  email?: string | null;
};

export interface CartItem {
  zoneId: string;
  seatIds?: string[];
  tableId?: string;
  quantity?: number;
}

// ── Admin accounts, roles and permissions ────────────────────────────────────
// Permission codes are produced by the backend catalog
// (apps/backend/src/services/permissions.ts) and used here only to decide what
// to render. Every code is enforced again server-side.

export type PermissionCode = string;

export interface AdminRoleRef {
  id: string;
  slug: string;
  name: string;
  isSuperAdmin: boolean;
}

export interface CurrentAdmin {
  id: string;
  email: string;
  name: string;
  role: AdminRoleRef;
  isSuperAdmin: boolean;
  permissions: PermissionCode[];
}

export interface AdminUser {
  id: string;
  email: string;
  name: string;
  active: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  role: AdminRoleRef;
}

export interface AdminRole {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  permissions: PermissionCode[];
  isSystem: boolean;
  isSuperAdmin: boolean;
  createdAt: string;
  userCount: number;
}

export interface PermissionGroup {
  resource: string;
  permissions: { code: PermissionCode; label: string }[];
}

export interface AuditLogEntry {
  id: string;
  actorId: string | null;
  actorEmail: string;
  action: string;
  resource: string | null;
  resourceId: string | null;
  metadata: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
}

export interface AuditLogPage {
  entries: AuditLogEntry[];
  total: number;
  limit: number;
  offset: number;
}

export interface ApiErrorBody {
  code: string;
  message: string;
}

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: string | ApiErrorBody;
}
