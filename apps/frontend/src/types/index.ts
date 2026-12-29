export type TicketStatus = 'BOOKED' | 'PENDING' | 'CONFIRMED' | 'REJECTED' | 'EXPIRED' | 'REFUNDED';

export type Currency = '₼';

export { formatPrice } from '../i18n/format';

export type GridCellState = 'empty' | 'blocked' | 'stage' | 'bar' | 'wall' | string;

export interface Furniture {
  groups?: number[];
  shape: TableShape;
  turn: number;
  slots: number[];
}

export type PlacedFurniture = Furniture & { row: number; col: number; rows?: number; cols?: number };

export interface GridLayout {
  furniture?: PlacedFurniture[];
  rowNumbering?: boolean;
  rows: number;
  cols: number;
  cells: GridCellState[][];
}

export interface GridTemplateZoneSlot {
  furniture?: PlacedFurniture[];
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

export type Contacts = Record<'name' | 'address' | 'phone' | 'whatsapp' | 'instagram' | 'map' | 'website' | 'ru' | 'az' | 'en', string>;

export interface Venue {
  draft?: boolean;
  contacts?: Contacts | null;
  cancelled?: boolean;
  id: string;
  name: string;
  slug: string;
  /** Null for an announced (SOON) event that has no date yet. */
  date: string | null;
  soon: boolean;
  /** Listing only: the venue sells tickets itself, the page shows no seat map, cart or prices. */
  salesDisabled: boolean;
  /** No seat map: the buyer picks a ticket count; sold from the admission zone. */
  generalAdmission: boolean;
  admissionZoneId: string | null;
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
  /** Admin who created the event; null for legacy rows (Super Admin only). */
  createdById: string | null;
}

export type ZoneType = 'GENERAL' | 'SEATED' | 'TABLE';
export type TableShape = 'ROUND' | 'RECT' | 'SOFA' | 'SQUARE';

export interface Zone {
  depositMode?: 'NONE' | 'PERSON' | 'TABLE' | 'WHOLE';
  depositAmount?: number;
  depositNote?: string;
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
  rowNumber?: number;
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
  depositInfo?: string | null;
  price: number;
  listPrice?: number | null;
  discountAmount?: number;
  promoCode?: string | null;
  receiptLink: string | null;
  status: TicketStatus;
  checkedIn: boolean;
  checkedInAt?: string | null;
  createdAt: string;
  bookedAt: string;
  expiresAt: string | null;
  groupId: string | null;
  seatId: string | null;
  tableId: string | null;
  seatNumber?: number | null;
  tableNumber?: number | null;
  emailDelivery?: TicketEmailDelivery | null;
  /** Card money for this ticket's order is not fully refunded (or a bank page is open): delete is refused. */
  cardMoneyHeld?: boolean;
}

/** A card payment that took money but could not confirm the booking. */
export interface TicketPaymentReview {
  amount: string;
  /** The whole amount is back on the card. */
  refunded: boolean;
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
  /** CONFIRMED when the total was 0 (100% promo): no payment step. */
  status?: 'BOOKED' | 'CONFIRMED';
  expiresAt?: string | null;
}

/** A payment the organiser must act on (see GET /api/payments/issues). */
export interface PaymentIssue {
  paymentId: string;
  providerPaymentId: string | null;
  status: string;
  failureCode: string | null;
  amount: string;
  refundedAmount: string;
  paidAt: string | null;
  createdAt: string;
  pendingRefund: { id: string; amount: string; createdAt: string } | null;
  venue: { id: string; name: string; date: string } | null;
  buyer: { name: string; phone: string; email: string | null } | null;
  tickets: Array<{ id: string; status: TicketStatus; zoneName: string | null; price: string }>;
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

/** A door-staff link of one event, as the event owner sees it. The secret is never listed. */
export interface CheckinPass {
  id: string;
  label: string | null;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
}

export type CheckinSession =
  | { kind: 'admin'; name: string }
  | {
      kind: 'pass';
      label: string | null;
      expiresAt: string;
      venue: { id: string; name: string; date: string | null };
    };

export interface CheckinStats {
  purchased: number;
  checkedIn: number;
}

/** Price and total count of a general-admission event, set in the event form. */
export interface AdmissionSettings {
  price: number;
  capacity: number;
}

export interface LogEntry {
  buyer: {
    name: string | null;
    phone: string | null;
    email: string | null;
    recipient: string | null;
    delivery: string | null;
    flags: string[];
  } | null;
  venue: string | null;
  time: string;
  key: string;
  event: string;
  status: string | null;
  amount: string | null;
  reference: string;
  checkout: string | null;
  detail: string | null;
}
