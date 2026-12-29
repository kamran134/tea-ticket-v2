import { GiftsTab } from './admin/GiftsTab';
import { effectivePosterSrc } from '../lib/posters';
import { Children, useState, useEffect, useMemo, useRef, type ReactNode } from 'react';
import './admin/event-actions.css';
import { ContactEditor } from './admin/ContactEditor';
import { GuestDialog } from './admin/GuestDialog';
import { api, adminRequest } from '../services/api';
import type { Venue, Ticket, TicketStatus, TicketEmailDeliveryStatus, PermissionCode } from '../types';
import { formatPrice } from '../types';
import { toast } from '../services/toast';
import { createShortId, generateSoonSlug, generateVenueSlug, slugify } from '../utils/slug';
import { useAdminAuth } from '../lib/adminAuth';
import { StatsTab } from './StatsTab';
import { SalesDashboard } from './admin/SalesDashboard';
import { GridMapEditor } from './GridMapEditor';
import {
  GeneralAdmissionFields,
  emptyGeneralAdmission,
  generalAdmissionFromZone,
  generalAdmissionPayload,
  type GeneralAdmissionForm,
} from './GeneralAdmissionFields';
import { ConfirmDialog } from './ConfirmDialog';
import { ThemeToggle } from './ThemeToggle';
import {
  VenueDescriptionFields,
  emptyVenueDescriptions,
  venueDescriptionsPayload,
  type VenueDescriptions,
} from './VenueDescriptionFields';
import {
  emptyVenuePlace,
  VenuePlaceFields,
  venuePlaceFromVenue,
  venuePlacePayload,
  type VenuePlace,
} from './VenuePlaceFields';
import { AdminLoginGate, NoAccess } from './AdminLoginGate';
import { UsersTab } from './admin/UsersTab';
import { RolesTab } from './admin/RolesTab';
import { LogsTab } from './admin/LogsTab';
import { AuditTab } from './admin/AuditTab';
import { ChangePasswordDialog } from './admin/ChangePasswordDialog';
import { InboundEmailBadge } from './InboundEmailBadge';
import { PromosTab } from './admin/PromosTab';
import { RefundDialog } from './admin/RefundDialog';
import { CheckinPassesDialog } from './admin/CheckinPassesDialog';
import { PaymentIssuesPanel } from './admin/PaymentIssuesPanel';
import { PickerInput } from './PickerInput';
import { eventTiming, nearestVenueId } from '../lib/eventTiming';

function EventActionGroup({ title, children }: { title: string; children: ReactNode }) {
  if (!Children.toArray(children).length) return null;
  return (
    <div className="event-action-group" role="group" aria-label={title}>
      <h4 className="text-xs font-semibold">{title}</h4>
      {children}
    </div>
  );
}

type PendingConfirm = {
  title: string;
  message: string;
  onConfirm: () => void;
  confirmLabel?: string;
  cancelLabel?: string | null;
  danger?: boolean;
};

type Tab = 'gifts' | 'venues' | 'gridmap' | 'tickets' | 'promos' | 'dashboard' | 'stats' | 'users' | 'roles' | 'audit' | 'logs';

const AGE_RATING_OPTIONS = ['', '0+', '6+', '12+', '16+', '18+'] as const;

const TABS: { id: Tab; label: string; permission: PermissionCode }[] = [
  { id: 'venues', label: 'Мероприятия', permission: 'events.view' },
  { id: 'gridmap', label: 'Схема', permission: 'events.edit' },
  { id: 'tickets', label: 'Билеты', permission: 'tickets.view' },
  { id: 'gifts', label: 'Сертификаты', permission: 'events.view' },
  { id: 'promos', label: 'Промокоды', permission: 'events.view' },
  { id: 'dashboard', label: 'Дашборд', permission: 'stats.view' },
  { id: 'stats', label: 'Статистика', permission: 'stats.view' },
  { id: 'users', label: 'Пользователи', permission: 'users.view' },
  { id: 'roles', label: 'Роли', permission: 'roles.view' },
  { id: 'logs', label: 'Логи', permission: 'audit.view' },
  { id: 'audit', label: 'Журнал', permission: 'audit.view' },
];
type TicketFilter = TicketStatus | 'ALL';

const PURCHASE_TIME_FORMAT = new Intl.DateTimeFormat('ru-RU', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Baku',
});

function formatPurchaseTime(iso: string): string {
  return PURCHASE_TIME_FORMAT.format(new Date(iso));
}

const TICKET_FILTERS: { value: TicketFilter; label: string }[] = [
  { value: 'ALL', label: 'Все' },
  { value: 'BOOKED', label: 'Новые' },
  { value: 'PENDING', label: 'Ожидают' },
  { value: 'CONFIRMED', label: 'Подтверждены' },
  { value: 'REFUNDED', label: 'Возвращены' },
  { value: 'REJECTED', label: 'Отклонены' },
  { value: 'EXPIRED', label: 'Истекли' },
];

const STATUS_STYLE: Record<TicketStatus, { label: string; className: string }> = {
  BOOKED:    { label: 'Забронирован', className: 'bg-blue-100 text-blue-700' },
  PENDING:   { label: 'Ожидает',      className: 'bg-amber-100 text-amber-700' },
  CONFIRMED: { label: 'Подтверждён',  className: 'bg-brand/10 text-brand' },
  REFUNDED:  { label: 'Возвращён',    className: 'bg-purple-100 text-purple-700' },
  REJECTED:  { label: 'Отклонён',     className: 'bg-red-100 text-red-600' },
  EXPIRED:   { label: 'Истёк',        className: 'bg-gray-100 text-gray-600' },
};

const EMAIL_STATUS_STYLE: Record<TicketEmailDeliveryStatus, { label: string; className: string }> = {
  PENDING:    { label: 'Email в очереди',     className: 'text-amber-700' },
  PROCESSING: { label: 'Email отправляется',  className: 'text-amber-700' },
  ACCEPTED:   { label: 'Email отправлен',     className: 'text-brand' },
  DELIVERED:  { label: 'Email доставлен',     className: 'text-brand' },
  BOUNCED:    { label: 'Email не доставлен',  className: 'text-red-700' },
  COMPLAINED: { label: 'Email — жалоба',      className: 'text-red-700' },
  FAILED:     { label: 'Ошибка email',        className: 'text-red-700' },
};

const REFUND_BUTTON = 'ml-auto shrink-0 rounded-lg bg-red-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-red-700';

/** Confirmed tickets, including guests who already came in (refunded on a second confirmation). */
function refundableTickets(tickets: Ticket[]): Ticket[] {
  return tickets.filter(t => t.status === 'CONFIRMED');
}

function groupBadge(tickets: Ticket[]): { label: string; className: string } {
  const first = tickets[0]?.status;
  if (first && tickets.every(t => t.status === first)) return STATUS_STYLE[first];
  return { label: 'Разные статусы', className: 'bg-gray-100 text-gray-600' };
}

function TicketAmount({ ticket, currency }: { ticket: Ticket; currency: string }) {
  const discounted = (ticket.discountAmount ?? 0) > 0;
  return (
    <>
      {discounted && (
        <span className="line-through text-gray-300 mr-1">
          {formatPrice(ticket.listPrice ?? ticket.price, currency)}
        </span>
      )}
      {formatPrice(ticket.price, currency)}
      {ticket.promoCode ? ` · ${ticket.promoCode}` : ''}
    </>
  );
}

const EVENT_DATE_HORIZON_YEARS = 5;
const EVENT_SLOT_RANGE_ERROR = 'Нельзя выбрать прошедшую дату или время. Дата — не дальше 5 лет.';

function formatLocalDate(d: Date): string {
  return new Date(d.getTime() + 4 * 3600000).toISOString().slice(0,10);
}

function formatLocalTime(d: Date): string {
  return new Date(d.getTime() + 4 * 3600000).toISOString().slice(11,16);
}

function eventDateBounds(now: Date): { min: string; max: string } {
  const max = new Date(now);
  max.setUTCFullYear(max.getUTCFullYear() + EVENT_DATE_HORIZON_YEARS);
  return { min: formatLocalDate(now), max: formatLocalDate(max) };
}

function isEventSlotAllowed(date: string, time: string, now = new Date()): boolean {
  const { min, max } = eventDateBounds(now);
  if (date < min || date > max) return false;
  if (date === min && time < formatLocalTime(now)) return false;
  return true;
}

function toDateInputValue(iso: string): string {
  return formatLocalDate(new Date(iso));
}

function toTimeInputValue(iso: string): string {
  return formatLocalTime(new Date(iso));
}

function combineDateAndTime(date: string, time: string): string {
  return `${date}T${time}:00+04:00`;
}

function toIsoFromDateAndTime(date: string, time: string): string {
  return new Date(combineDateAndTime(date, time)).toISOString();
}

const DATE_TIME_INPUT_CLASS =
  'w-full border border-gray-300 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand';
const DATE_TIME_INPUT_CLASS_COMPACT =
  'w-full border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm focus:outline-none focus:ring-1 focus:ring-brand/40';

/** Events start in the evening: the hours offered and the allowed minutes. */
const EVENT_START_HOURS = ['18', '19', '20', '21', '22', '23'];
const EVENT_START_MINUTES = ['00', '15', '30', '45'];

/**
 * Hour and minute dropdowns that produce one "HH:MM" value. A time already stored on the event
 * is kept as an option even when it falls outside the usual choices.
 */
function VenueTimeSelect({
  value,
  onChange,
  className,
  min,
  required,
  disabled,
}: {
  value: string;
  onChange: (value: string) => void;
  className: string;
  /** Earliest allowed "HH:MM" for today's date. */
  min?: string;
  required?: boolean;
  disabled?: boolean;
}) {
  const [storedHour, storedMinute] = value ? value.split(':') : ['', ''];
  // A half-picked time stays local until both parts are chosen.
  const [hour, setHour] = useState(storedHour);
  const [minute, setMinute] = useState(storedMinute);

  useEffect(() => {
    setHour(storedHour);
    setMinute(storedMinute);
  }, [storedHour, storedMinute]);

  const hourOptions = [...new Set([...EVENT_START_HOURS, hour].filter(Boolean))].sort();
  const minuteOptions = [...new Set([...EVENT_START_MINUTES, minute].filter(Boolean))].sort();

  // "HH:MM" strings of the same width compare correctly as text.
  const hourUnavailable = (h: string) => !!min && `${h}:59` < min;
  const minuteUnavailable = (m: string) => !!min && !!hour && `${hour}:${m}` < min;

  const commit = (nextHour: string, nextMinute: string) => {
    onChange(nextHour && nextMinute ? `${nextHour}:${nextMinute}` : '');
  };

  return (
    <div className="grid grid-cols-2 gap-2">
      <select
        aria-label="Час"
        className={className}
        value={hour}
        required={required}
        disabled={disabled}
        onChange={e => {
          setHour(e.target.value);
          commit(e.target.value, minute);
        }}
      >
        <option value="">ЧЧ</option>
        {hourOptions.map(h => (
          <option key={h} value={h} disabled={hourUnavailable(h)}>{h}</option>
        ))}
      </select>
      <select
        aria-label="Минуты"
        className={className}
        value={minute}
        required={required}
        disabled={disabled}
        onChange={e => {
          setMinute(e.target.value);
          commit(hour, e.target.value);
        }}
      >
        <option value="">ММ</option>
        {minuteOptions.map(m => (
          <option key={m} value={m} disabled={minuteUnavailable(m)}>{m}</option>
        ))}
      </select>
    </div>
  );
}

function VenueDateTimeFields({
  date,
  time,
  onDateChange,
  onTimeChange,
  className,
  required,
  disabled = false,
}: {
  date: string;
  time: string;
  onDateChange: (value: string) => void;
  onTimeChange: (value: string) => void;
  className: string;
  required?: boolean;
  /** SOON events have no date yet, so both pickers are switched off. */
  disabled?: boolean;
}) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const { min: minDate, max: maxDate } = eventDateBounds(now);
  const minTime = date === minDate ? formatLocalTime(now) : undefined;

  useEffect(() => {
    if (required && minTime && time && time < minTime) onTimeChange('');
  }, [required, minTime, time, onTimeChange]);

  const refreshNow = () => setNow(new Date());

  const handleDateChange = (value: string) => {
    if (value && (value < minDate || value > maxDate)) return;
    onDateChange(value);
  };

  const handleTimeChange = (value: string) => {
    if (minTime && value && value < minTime) return;
    onTimeChange(value);
  };

  return (
    <div className="grid grid-cols-2 gap-3">
      <label className="block min-w-0">
        <span className="text-xs text-gray-500 mb-1 block">Дата</span>
        <PickerInput
          type="date"
          className={className}
          value={date}
          min={minDate}
          max={maxDate}
          onFocus={refreshNow}
          onChange={e => handleDateChange(e.target.value)}
          required={required && !disabled}
          disabled={disabled}
        />
      </label>
      <div className="block min-w-0">
        <span className="text-xs text-gray-500 mb-1 block">Время (Баку)</span>
        <VenueTimeSelect
          value={time}
          onChange={handleTimeChange}
          className={className}
          min={minTime}
          required={required && !disabled}
          disabled={disabled}
        />
      </div>
    </div>
  );
}

export function ManagePanel() {
  const auth = useAdminAuth();
  const authenticated = auth.state === 'authenticated';
  const [tab, setTab] = useState<Tab>('venues');
  const [showPasswordDialog, setShowPasswordDialog] = useState(false);

  // Venues
  const [venues, setVenues] = useState<Venue[]>([]);
  const [creating, setCreating] = useState(false);
  const [step, setStep] = useState(0);
  const [savingEvent, setSavingEvent] = useState(false);
  const [poster, setPoster] = useState<File>();
  const [list, setList] = useState<ReturnType<typeof eventTiming>>('active');
  const [clock, setClock] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setClock(Date.now()), 10000);
    return () => clearInterval(timer);
  }, []);
  const [guests, setGuests] = useState<Venue | null>(null);
  const [contacts, setContacts] = useState<Venue['contacts']>(null);
  const [editContacts, setEditContacts] = useState<Venue['contacts']>(null);
  const [venueSearch, setVenueSearch] = useState('');
  const [newVenueName, setNewVenueName] = useState('');
  const [newVenueDate, setNewVenueDate] = useState('');
  const [newVenueTime, setNewVenueTime] = useState('');
  const [newVenueSoon, setNewVenueSoon] = useState(false);
  const [newVenueSalesDisabled, setNewVenueSalesDisabled] = useState(false);
  const [newVenueAdmission, setNewVenueAdmission] = useState<GeneralAdmissionForm>(() => emptyGeneralAdmission());
  const [newVenueShortId, setNewVenueShortId] = useState('');
  const [newVenueDescriptions, setNewVenueDescriptions] = useState<VenueDescriptions>(() => emptyVenueDescriptions());
  const [newVenueAgeRating, setNewVenueAgeRating] = useState('');
  const [newVenuePlace, setNewVenuePlace] = useState<VenuePlace>(() => emptyVenuePlace());
  const [newVenueSlug, setNewVenueSlug] = useState('');
  const [slugManuallyEdited, setSlugManuallyEdited] = useState(false);
  const [slugStatus, setSlugStatus] = useState<'idle' | 'checking' | 'available' | 'taken'>('idle');
  const [editingSlugId, setEditingSlugId] = useState<string | null>(null);
  const [editingSlugValue, setEditingSlugValue] = useState('');
  const [uploadingPosterId, setUploadingPosterId] = useState<string | null>(null);
  const [editingVenueId, setEditingVenueId] = useState<string | null>(null);
  const [checkinPassesVenue, setCheckinPassesVenue] = useState<Venue | null>(null);
  const [editVenueName, setEditVenueName] = useState('');
  const [editVenueDate, setEditVenueDate] = useState('');
  const [editVenueTime, setEditVenueTime] = useState('');
  const [editVenueDescriptions, setEditVenueDescriptions] = useState<VenueDescriptions>(() => emptyVenueDescriptions());
  const [editVenueAgeRating, setEditVenueAgeRating] = useState('');
  const [editVenueSalesDisabled, setEditVenueSalesDisabled] = useState(false);
  const [editVenueAdmission, setEditVenueAdmission] = useState<GeneralAdmissionForm>(() => emptyGeneralAdmission());
  const [editVenueAdmissionSold, setEditVenueAdmissionSold] = useState(0);
  const [editVenueSoon, setEditVenueSoon] = useState(false);
  const [editVenuePlace, setEditVenuePlace] = useState<VenuePlace>(() => emptyVenuePlace());
  const [savingVenueEdit, setSavingVenueEdit] = useState(false);

  // Schema (grid map) — which venue is selected for editing
  const [selectedVenueId, setSelectedVenueId] = useState('');

  // Tickets
  const [allTickets, setAllTickets] = useState<Ticket[]>([]);
  const [ticketFilter, setTicketFilter] = useState<TicketFilter>('ALL');
  const [filterVenueId, setFilterVenueId] = useState('');
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [refundTickets, setRefundTickets] = useState<Ticket[] | null>(null);

  // Confirm dialog
  const [pendingConfirm, setPendingConfirm] = useState<PendingConfirm | null>(null);

  const requestConfirm = (title: string, message: string, onConfirm: () => void) =>
    setPendingConfirm({ title, message, onConfirm });

  useEffect(() => {
    if (!authenticated) return;
    api.getVenues({ all: true }).then(list => {
      setVenues(list);
      // Preselect the nearest event once; a choice the admin already made wins.
      setFilterVenueId(current => current || nearestVenueId(list));
    });
  }, [authenticated]);

  // Auto-suggest a slug from name+date until the admin edits it by hand
  useEffect(() => {
    if (slugManuallyEdited) return;
    setNewVenueSlug(
      newVenueSoon ? generateSoonSlug(newVenueName, newVenueShortId) : generateVenueSlug(newVenueName, newVenueDate),
    );
  }, [newVenueName, newVenueDate, newVenueSoon, newVenueShortId, slugManuallyEdited]);

  // Debounced availability check for the new-venue slug
  useEffect(() => {
    if (!newVenueSlug) { setSlugStatus('idle'); return; }
    setSlugStatus('checking');
    const t = setTimeout(() => {
      api.checkSlugAvailable(newVenueSlug)
        .then(r => setSlugStatus(r.available ? 'available' : 'taken'))
        .catch(() => setSlugStatus('idle'));
    }, 400);
    return () => clearTimeout(t);
  }, [newVenueSlug]);

  const [paymentIssuesKey, setPaymentIssuesKey] = useState(0);

  // Only the latest request may write the list: switching the event filter
  // while an older request is in flight must not show the previous event.
  const ticketsRequestRef = useRef(0);
  const loadTickets = () => {
    const requestId = ++ticketsRequestRef.current;
    setTicketsLoading(true);
    setPaymentIssuesKey(k => k + 1);
    api.getTickets(filterVenueId || undefined)
      .then(tickets => {
        if (requestId === ticketsRequestRef.current) setAllTickets(tickets);
      })
      .finally(() => {
        if (requestId === ticketsRequestRef.current) setTicketsLoading(false);
      });
  };

  useEffect(() => {
    if (tab === 'tickets' && authenticated) loadTickets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, filterVenueId, authenticated]);

  const errMsg = (err: unknown) => err instanceof Error ? err.message : 'Ошибка';

  // --- Venue handlers ---

  const createVenue = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newVenueSoon && !isEventSlotAllowed(newVenueDate, newVenueTime)) {
      toast.error(EVENT_SLOT_RANGE_ERROR);
      return;
    }
    if (!newVenueName.trim() || savingEvent) return;
    if (step < 2) { setStep(step + 1); return; }
    const admission = generalAdmissionPayload(newVenueAdmission);
    if (!admission.ok) {
      toast.error(admission.error);
      return;
    }
    try {
      setSavingEvent(true);
      const venue = await api.createVenue({
        contacts,
        active: !canEditEvents,
        name: newVenueName.trim(),
        soon: newVenueSoon,
        salesDisabled: newVenueSalesDisabled,
        ...admission.value,
        ...(newVenueSoon ? {} : { date: toIsoFromDateAndTime(newVenueDate, newVenueTime) }),
        slug: newVenueSlug || undefined,
        ...venueDescriptionsPayload(newVenueDescriptions),
        ageRating: newVenueAgeRating || null,
        ...venuePlacePayload(newVenuePlace),
      });
      setContacts(null);
      setList(eventTiming(venue));
      setVenues(v => [venue, ...v]);
      if (poster && canEditEvents) await uploadPoster(venue.id, poster);
      setPoster(undefined);
      setVenueSearch('');
      setStep(0);
      setCreating(false);
      if (canEditEvents && !newVenueSalesDisabled && !newVenueAdmission.enabled) {
        setSelectedVenueId(venue.id);
        setTab('gridmap');
      }
      setNewVenueName('');
      setNewVenueDate('');
      setNewVenueTime('');
      setNewVenueSoon(false);
      setNewVenueSalesDisabled(false);
      setNewVenueAdmission(emptyGeneralAdmission());
      setNewVenueShortId('');
      setNewVenueDescriptions(emptyVenueDescriptions());
      setNewVenueAgeRating('');
      setNewVenuePlace(emptyVenuePlace());
      setNewVenueSlug('');
      setSlugManuallyEdited(false);
      setSlugStatus('idle');
      toast.success(canEditEvents ? 'Черновик сохранён' : 'Мероприятие создано');
    } catch (err) {
      toast.error(errMsg(err));
    } finally { setSavingEvent(false); }
  };

  const startEditVenue = (v: Venue) => {
    setEditingVenueId(v.id);
    setEditContacts(v.contacts);
    setEditVenueName(v.name);
    setEditVenueDate(v.date ? toDateInputValue(v.date) : '');
    setEditVenueTime(v.date ? toTimeInputValue(v.date) : '');
    setEditVenueDescriptions({
      ru: v.description ?? '',
      az: v.descriptionAz ?? '',
      en: v.descriptionEn ?? '',
    });
    setEditVenueAgeRating(v.ageRating ?? '');
    setEditVenueSalesDisabled(v.salesDisabled);
    setEditVenueSoon(v.soon);
    setEditVenuePlace(venuePlaceFromVenue(v));
    setEditVenueAdmission(generalAdmissionFromZone(v.generalAdmission, undefined));
    setEditVenueAdmissionSold(0);
    if (v.generalAdmission) {
      // Price and count live on the admission zone, the only zone GET /zones returns now.
      api.getZones(v.id)
        .then(zones => {
          const zone = zones.find(z => z.id === v.admissionZoneId);
          setEditVenueAdmission(generalAdmissionFromZone(true, zone));
          setEditVenueAdmissionSold(zone ? zone.capacity - (zone.available ?? zone.capacity) : 0);
        })
        .catch(err => toast.error(errMsg(err)));
    }
  };

  const saveVenueEdit = async (id: string) => {
    const current = venues.find(v => v.id === id);
    const hasDate = Boolean(editVenueDate && editVenueTime);
    if (!editVenueName.trim()) return;
    // An announcement (SOON) has no date; a normal event must have one.
    if (!editVenueSoon && !hasDate) {
      toast.error('Укажите дату и время или отметьте SOON');
      return;
    }
    const unchangedSlot = current?.date
      ? editVenueDate === toDateInputValue(current.date) && editVenueTime === toTimeInputValue(current.date)
      : false;
    if (!editVenueSoon && !unchangedSlot && !isEventSlotAllowed(editVenueDate, editVenueTime)) {
      toast.error(EVENT_SLOT_RANGE_ERROR);
      return;
    }
    const admission = generalAdmissionPayload(editVenueAdmission);
    if (!admission.ok) {
      toast.error(admission.error);
      return;
    }
    setSavingVenueEdit(true);
    try {
      const updated = await api.updateVenue(id, {
        contacts: editContacts,
        name: editVenueName.trim(),
        soon: editVenueSoon,
        date: editVenueSoon ? null : toIsoFromDateAndTime(editVenueDate, editVenueTime),
        ...venueDescriptionsPayload(editVenueDescriptions),
        ageRating: editVenueAgeRating || null,
        salesDisabled: editVenueSalesDisabled,
        ...admission.value,
        ...venuePlacePayload(editVenuePlace),
      });
      setVenues(v => v.map(venue => (venue.id === updated.id ? updated : venue)));
      setEditingVenueId(null);
      toast.success('Мероприятие обновлено');
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setSavingVenueEdit(false);
    }
  };

  const toggleVenueActive = async (id: string, active: boolean) => {
    try {
      const updated = await api.toggleVenue(id, active);
      setList(eventTiming(updated));
      setVenues(v => v.map(venue => (venue.id === updated.id ? updated : venue)));
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const copyRegistrationLink = (slug: string) => {
    const url = `${window.location.origin}/e/${slug}`;
    navigator.clipboard.writeText(url).then(() => toast.success('Ссылка скопирована'));
  };

  const copyTicketLink = (id: string) => {
    const url = `${window.location.origin}/ticket?id=${id}`;
    navigator.clipboard.writeText(url).then(() => toast.success('Ссылка на билет скопирована'));
  };

  const saveVenueSlug = async (id: string) => {
    const slug = slugify(editingSlugValue);
    if (!slug) { toast.error('Пустой слаг'); return; }
    try {
      const updated = await api.updateVenueSlug(id, slug);
      setVenues(v => v.map(venue => (venue.id === updated.id ? updated : venue)));
      setEditingSlugId(null);
      toast.success('Слаг обновлён');
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const uploadPoster = async (id: string, file: File) => {
    setUploadingPosterId(id);
    try {
      const updated = await api.uploadPoster(id, file);
      setVenues(v => v.map(venue => (venue.id === updated.id ? updated : venue)));
      toast.success('Постер загружен');
    } catch (err) {
      toast.error(errMsg(err));
    } finally {
      setUploadingPosterId(null);
    }
  };

  // --- Ticket handlers ---

  // Receipts are served via an authenticated endpoint now, not a plain static
  // URL — a bare <a href> can't carry the admin token, so fetch it as a blob
  // and open that instead.
  const openReceipt = async (ticketId: string) => {
    try {
      const blob = await api.getReceiptBlob(ticketId);
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener,noreferrer');
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const handleTicketStatus = async (id: string, status: 'CONFIRMED' | 'REJECTED') => {
    try {
      const ticket = allTickets.find(t => t.id === id);
      await api.updateTicketStatus(id, status);
      setAllTickets(ts =>
        ts.map(t =>
          (ticket?.groupId ? t.groupId === ticket.groupId : t.id === id)
            ? { ...t, status }
            : t,
        ),
      );
      toast.success(status === 'CONFIRMED' ? 'Билет подтверждён' : 'Билет отклонён');
      // Refresh to pick up EmailJob status after enqueue
      if (status === 'CONFIRMED') {
        loadTickets();
      }
    } catch (err) {
      toast.error(errMsg(err));
    }
  };

  const toggleGroupExpanded = (key: string) => {
    setExpandedGroups(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  };

  // --- Derived state ---

  const selectedVenue = venues.find(v => v.id === selectedVenueId && eventTiming(v,clock) !== 'past');

  const filterVenue = venues.find(v => v.id === filterVenueId);
  const ticketCurrency = filterVenue?.currency ?? '₼';

  const ticketCounts = useMemo(() => ({
    ALL: allTickets.length,
    BOOKED: allTickets.filter(t => t.status === 'BOOKED').length,
    PENDING: allTickets.filter(t => t.status === 'PENDING').length,
    CONFIRMED: allTickets.filter(t => t.status === 'CONFIRMED').length,
    REFUNDED: allTickets.filter(t => t.status === 'REFUNDED').length,
    REJECTED: allTickets.filter(t => t.status === 'REJECTED').length,
    EXPIRED: allTickets.filter(t => t.status === 'EXPIRED').length,
  }), [allTickets]);

  const displayedTickets = useMemo(() =>
    ticketFilter === 'ALL' ? allTickets : allTickets.filter(t => t.status === ticketFilter),
    [allTickets, ticketFilter],
  );

  // Group tickets sharing a groupId into one accordion row; solo tickets
  // (groupId === null) stay as their own single-item "group".
  const displayedGroups = useMemo(() => {
    const order: string[] = [];
    const byKey = new Map<string, Ticket[]>();
    for (const t of displayedTickets) {
      const key = t.groupId ?? t.id;
      if (!byKey.has(key)) { byKey.set(key, []); order.push(key); }
      byKey.get(key)!.push(t);
    }
    return order.map(key => ({ key, tickets: byKey.get(key)! }));
  }, [displayedTickets]);

  const visibleTabs = TABS.filter(t => auth.can(t.permission) && ((t.id !== 'gifts' && t.id !== 'logs') || auth.admin?.isSuperAdmin));
  const visibleTabIds = visibleTabs.map(t => t.id).join(',');

  useEffect(() => {
    if (!authenticated) return;
    const ids = visibleTabIds ? (visibleTabIds.split(',') as Tab[]) : [];
    if (ids.length === 0) return;
    if (!ids.includes(tab)) setTab(ids[0]);
  }, [authenticated, tab, visibleTabIds]);

  const canCreateEvents = auth.can('events.create');
  const canEditEvents = auth.can('events.edit');
  const canDeleteTemplates = auth.can('events.deletetemplates');
  const canEditTickets = auth.can('tickets.edit');
  const canRefundTickets = auth.can('tickets.refund');

  const canCheckin = auth.can('tickets.checkin');

  // Mirrors backend canAccessVenue(): events.viewall only opens other admins'
  // events for reading, so change controls render for own events only.
  const ownsVenue = (venueId: string | null): boolean => {
    const admin = auth.admin;
    if (!admin) return false;
    if (admin.isSuperAdmin) return true;
    if (!venueId) return false;
    return venues.find(v => v.id === venueId)?.createdById === admin.id;
  };
  const editableVenues = venues.filter(v => ownsVenue(v.id) && eventTiming(v,clock) !== 'past');

  return (
    <AdminLoginGate auth={auth} title="Управление">
    <div className="app-bg">
      <div className="lg:ml-60"><div className="max-w-6xl mx-auto p-4 sm:p-7 space-y-5">
        <div className="flex flex-wrap justify-between items-center gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-800">{visibleTabs.find(t => t.id === tab)?.label ?? 'Управление'}</h1>
            {auth.admin && (
              <div className="text-xs text-gray-400 mt-0.5">
                {auth.admin.name} · {auth.admin.role.name}
              </div>
            )}
          </div>
          <div className="flex items-center gap-3">
            <InboundEmailBadge authenticated={authenticated} />
            <ThemeToggle />
            {canCheckin && (
              <a href="/admin.html" className="text-sm text-brand hover:underline">
                Сканер
              </a>
            )}
            <button
              onClick={() => setShowPasswordDialog(true)}
              className="text-sm text-gray-500 hover:text-gray-800 transition-colors"
            >
              Пароль
            </button>
            <button
              onClick={() => void auth.logout()}
              className="text-sm text-gray-500 hover:text-gray-800 transition-colors"
            >
              Выйти
            </button>
          </div>
        </div>

        {visibleTabs.length === 0 ? (
          <NoAccess message="У вашей роли нет доступа ни к одному разделу. Обратитесь к администратору." />
        ) : (
          <>
        {/* Tabs */}
        <nav aria-label="Разделы управления" className="flex gap-1 overflow-x-auto rounded-xl bg-[#21192e] p-2 lg:fixed lg:inset-y-0 lg:left-0 lg:w-60 lg:flex-col lg:rounded-none lg:p-4 lg:!mt-0 lg:overflow-y-auto">
          <a href="/" className="hidden lg:block text-[#ffca79] font-bold tracking-widest text-sm px-3 py-6">BIR MANAT BAND</a>
          {visibleTabs.map(t => (
            <button
              key={t.id}
              onClick={() => {
                if (t.id === 'tickets' && tab !== 'tickets') {
                  setFilterVenueId(nearestVenueId(venues));
                }
                setTab(t.id);
              }}
              className={`px-4 py-3 text-left rounded-lg text-sm font-medium transition-colors whitespace-nowrap ${
                tab === t.id
                  ? 'bg-[#ffca79] text-[#21192e]'
                  : 'text-white hover:bg-white/10'
              }`}
            >
              {t.label}
              {t.id === 'tickets' && ticketCounts.BOOKED > 0 && (
                <span className="ml-1.5 bg-red-500 text-white text-xs rounded-full px-1.5 py-0.5">
                  {ticketCounts.BOOKED}
                </span>
              )}
            </button>
          ))}
        </nav>
        {tab === 'gifts' && auth.admin?.isSuperAdmin && <GiftsTab />}

        {/* VENUES TAB */}
        {tab === 'venues' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-3">
              <input className="flex-1 border rounded-xl p-3 min-w-0" placeholder="Найти концерт или площадку" value={venueSearch} onChange={e => setVenueSearch(e.target.value)}/>
              {canCreateEvents && <button className="bg-brand text-neutral-950 px-5 py-3 rounded-xl font-semibold" onClick={() => setCreating(!creating)}>
                {creating ? 'Свернуть' : newVenueName ? 'Продолжить создание' : '+ Новое мероприятие'}
              </button>}
            </div>
            {canCreateEvents && creating && (
            <form onSubmit={createVenue} className="bg-white rounded-2xl shadow-sm p-5 sm:p-7 space-y-5">
              <div className="grid grid-cols-3 gap-2">
                {['Основное', 'Описание', 'Продажи'].map((title,i) =>
                  <button type="button" key={title} disabled={i > step} onClick={() => setStep(i)}
                    className={'py-3 text-xs sm:text-sm font-semibold border-b-2 ' + (step === i ? 'border-brand' : 'border-gray-200 text-gray-400')}>
                    {i+1} · {title}
                  </button>)}
              </div>
              {step === 0 && <>
              <h2 className="font-bold">Когда и где пройдёт мероприятие?</h2>
              <input
                type="text"
                placeholder="Название"
                className="w-full border border-gray-300 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
                value={newVenueName}
                onChange={e => setNewVenueName(e.target.value)}
                required
              />
              <label className="flex items-center gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  className="h-4 w-4"
                  checked={newVenueSoon}
                  onChange={e => {
                    setNewVenueSoon(e.target.checked);
                    if (e.target.checked) setNewVenueShortId(createShortId());
                  }}
                />
                Анонс без даты и места
              </label>
              <VenueDateTimeFields
                date={newVenueDate}
                time={newVenueTime}
                onDateChange={setNewVenueDate}
                onTimeChange={setNewVenueTime}
                className={DATE_TIME_INPUT_CLASS}
                required
                disabled={newVenueSoon}
              />
              <VenuePlaceFields value={newVenuePlace} onChange={setNewVenuePlace} />
              </>}
              {step === 1 && <>
              {canEditEvents && <label className="block text-sm">Афиша
                <input className="block mt-2 max-w-full" type="file" accept="image/*" onChange={e => setPoster(e.target.files?.[0])}/>
                {poster && <span>{poster.name}</span>}
              </label>}
              <ContactEditor value={contacts} change={setContacts} />
              <VenueDescriptionFields
                value={newVenueDescriptions}
                onChange={setNewVenueDescriptions}
              />
              <div>
                <label className="block text-xs text-gray-400 mb-1">Возрастной ценз</label>
                <select
                  className="w-full border border-gray-300 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand bg-white"
                  value={newVenueAgeRating}
                  onChange={e => setNewVenueAgeRating(e.target.value)}
                >
                  {AGE_RATING_OPTIONS.map(opt => (
                    <option key={opt || 'none'} value={opt}>
                      {opt || 'Не указан'}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <div className="flex items-center gap-1.5 text-xs text-gray-400 mb-1">
                  <span className="font-mono">/e/</span>
                  <span>слаг ссылки на страницу мероприятия</span>
                </div>
                <input
                  type="text"
                  placeholder="letnyaya-vecherinka-2026-08-15"
                  className="w-full border border-gray-300 rounded-lg px-4 py-2.5 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
                  value={newVenueSlug}
                  onChange={e => { setSlugManuallyEdited(true); setNewVenueSlug(slugify(e.target.value)); }}
                  required
                />
                {slugStatus === 'checking' && (
                  <p className="text-xs text-gray-400 mt-1">Проверка...</p>
                )}
                {slugStatus === 'available' && (
                  <p className="text-xs text-brand mt-1">✓ свободен</p>
                )}
                {slugStatus === 'taken' && (
                  <p className="text-xs text-red-600 mt-1">Уже занят, выберите другой</p>
                )}
              </div>
              </>}
              {step === 2 && <>
                <h2 className="font-bold">Как будут продаваться билеты?</h2>
                {['С выбором мест на схеме зала', 'Без выбора мест · только количество', 'Через заведение · только описание и контакты'].map((label,i) =>
                  <label key={i} className="flex items-center gap-3 border rounded-xl p-4 cursor-pointer has-[:checked]:border-brand">
                    <input type="radio" name="format" checked={(newVenueSalesDisabled ? 2 : newVenueAdmission.enabled ? 1 : 0) === i}
                      onChange={() => { setNewVenueSalesDisabled(i === 2); setNewVenueAdmission({...newVenueAdmission, enabled:i === 1}); }}/>
                    {label}
                  </label>)}
                <GeneralAdmissionFields hideToggle value={newVenueAdmission} onChange={setNewVenueAdmission} currency="₼"/>
                <div className="bg-gray-50 rounded-xl p-4 text-sm">
                  <strong>{newVenueName}</strong> · {newVenueSoon ? 'Скоро' : newVenueDate + ' ' + newVenueTime} {newVenuePlace.name && ' · ' + newVenuePlace.name}
                  {canEditEvents && <p className="mt-2">Сначала сохраним мероприятие скрытым. После проверки настроек его можно опубликовать.</p>}
                </div>
              </>}
              <div className="flex gap-3 justify-end">
                {step > 0 && <button type="button" onClick={() => setStep(step-1)}>Назад</button>}
                <button type="submit" disabled={savingEvent || (step > 0 && slugStatus === 'taken')} className="px-5 py-3 bg-brand text-neutral-950 rounded-xl font-semibold disabled:opacity-50">
                  {step < 2 ? 'Далее →' : !canEditEvents ? 'Создать' : newVenueSalesDisabled || newVenueAdmission.enabled ? 'Сохранить черновик' : 'Сохранить и настроить зал →'}
                </button>
              </div>
            </form>)}

            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                {(['active','upcoming','draft','past'] as const).map((state,i) => <button key={state}
                  aria-pressed={list === state} onClick={() => setList(state)}
                  className={'rounded-xl px-3 py-2 text-sm ' + (state === list ? 'bg-brand text-neutral-950' : 'bg-white')}>
                  {['Активные','Предстоящие и скрытые','Черновики','Архив'][i]} · {venues.filter(v => eventTiming(v, clock) === state).length}
                </button>)}
              </div>
              {venues.filter(v => eventTiming(v, clock) === list && [v.name,v.venueName].join(' ').toLowerCase().includes(venueSearch.trim().toLowerCase())).map(v => {
                const canManage = list !== 'past' && canEditEvents && ownsVenue(v.id);
                return (
                <div key={v.id} className={`admin-event-card admin-event-card--${eventTiming(v)} rounded-xl shadow-sm p-4`}>
                  <div className={'flex flex-col gap-3 ' + (editingVenueId === v.id ? '' : 'xl:flex-row xl:justify-between')}>
                    <div className={'flex gap-3 min-w-0 ' + (editingVenueId === v.id ? 'w-full' : '')}>
                      {effectivePosterSrc(v) ? (
                        <img
                          src={effectivePosterSrc(v) ?? undefined}
                          alt=""
                          className="w-14 h-14 rounded-lg object-cover shrink-0 border border-gray-100"
                        />
                      ) : (
                        <div className="w-14 h-14 rounded-lg bg-gray-50 border border-gray-100 shrink-0" />
                      )}
                      <div className="min-w-0 flex-1">
                        {editingVenueId === v.id ? (
                          <div className="space-y-1.5 mb-1.5 w-full">
                            <input
                              type="text"
                              autoFocus
                              className="border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm w-full focus:outline-none focus:ring-1 focus:ring-brand/40"
                              value={editVenueName}
                              onChange={e => setEditVenueName(e.target.value)}
                            />
                            <label className="flex items-center gap-2 text-sm text-gray-700">
                              <input
                                type="checkbox"
                                className="h-4 w-4"
                                checked={editVenueSoon}
                                onChange={e => setEditVenueSoon(e.target.checked)}
                              />
                              SOON: дата и место пока неизвестны
                            </label>
                            <label className="flex items-center gap-2 text-sm text-gray-700">
                              <input
                                type="checkbox"
                                className="h-4 w-4"
                                checked={editVenueSalesDisabled}
                                onChange={e => setEditVenueSalesDisabled(e.target.checked)}
                              />
                              Без продажи билетов: только описание и контакты заведения
                            </label>
                            <GeneralAdmissionFields
                              value={editVenueAdmission}
                              onChange={setEditVenueAdmission}
                              currency={v.currency}
                              sold={editVenueAdmissionSold}
                              compact
                            />
                            <VenueDateTimeFields
                              date={editVenueDate}
                              time={editVenueTime}
                              onDateChange={setEditVenueDate}
                              onTimeChange={setEditVenueTime}
                              className={DATE_TIME_INPUT_CLASS_COMPACT}
                              required={!editVenueSoon}
                              disabled={editVenueSoon}
                            />
                            <ContactEditor value={editContacts} change={setEditContacts} />
                            <VenuePlaceFields value={editVenuePlace} onChange={setEditVenuePlace} compact />
                            <VenueDescriptionFields
                              value={editVenueDescriptions}
                              onChange={setEditVenueDescriptions}
                              compact
                            />
                            <select
                              className="border border-gray-300 rounded-lg px-2.5 py-1.5 text-sm w-full focus:outline-none focus:ring-1 focus:ring-brand/40 bg-white"
                              value={editVenueAgeRating}
                              onChange={e => setEditVenueAgeRating(e.target.value)}
                              aria-label="Возрастной ценз"
                            >
                              {AGE_RATING_OPTIONS.map(opt => (
                                <option key={opt || 'none'} value={opt}>
                                  {opt || 'Ценз не указан'}
                                </option>
                              ))}
                            </select>
                            <div className="flex gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => saveVenueEdit(v.id)}
                                disabled={savingVenueEdit}
                                className="flex-1 py-2 px-3 bg-brand text-neutral-950 rounded-lg text-sm font-semibold hover:bg-brand-hover transition-colors disabled:opacity-50"
                              >
                                Сохранить
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingVenueId(null)}
                                disabled={savingVenueEdit}
                                className="flex-1 py-2 px-3 rounded-lg text-sm font-semibold border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 transition-colors disabled:opacity-50"
                              >
                                Отмена
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <div className="flex items-center gap-2 flex-wrap">
                              <div className="font-semibold text-gray-800">{v.name}</div>
                              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                                v.active ? 'bg-brand/10 text-brand' : 'bg-gray-100 text-gray-500'
                              }`}>
                                {v.cancelled ? 'Отменено' : list === 'past' ? 'Завершено' : list === 'draft' ? 'Черновик' : v.active ? 'Активно' : 'Скрыто'}
                              </span>
                              {v.salesDisabled && (
                                <span
                                  className="text-xs px-2 py-0.5 rounded-full font-medium bg-amber-100 text-amber-700"
                                  title="Страница без продажи: только описание и контакты"
                                >
                                  Без продажи
                                </span>
                              )}
                              {v.generalAdmission && (
                                <span
                                  className="text-xs px-2 py-0.5 rounded-full font-medium bg-sky-100 text-sky-700"
                                  title="Покупатель выбирает только количество билетов, схемы зала нет"
                                >
                                  Без мест
                                </span>
                              )}
                            </div>
                            <div className="text-sm text-gray-500 mt-0.5">
                              {v.date ? formatPurchaseTime(v.date) : 'SOON, дата уточняется'}
                              {v.ageRating ? ` · ${v.ageRating}` : ''}
                              {v.venueName ? ` · ${v.venueName}` : ''}
                            </div>
                          </>
                        )}

                        {editingSlugId === v.id ? (
                          <div className="flex items-center gap-1.5 mt-1.5">
                            <span className="text-xs text-gray-400 font-mono shrink-0">/e/</span>
                            <input
                              type="text"
                              autoFocus
                              className="border border-gray-300 rounded px-2 py-1 text-xs font-mono w-40 focus:outline-none focus:ring-1 focus:ring-brand/40"
                              value={editingSlugValue}
                              onChange={e => setEditingSlugValue(e.target.value)}
                              onKeyDown={e => e.key === 'Enter' && saveVenueSlug(v.id)}
                            />
                            <button
                              onClick={() => saveVenueSlug(v.id)}
                              className="text-xs text-brand hover:underline shrink-0"
                            >
                              Сохранить
                            </button>
                            <button
                              onClick={() => setEditingSlugId(null)}
                              className="text-xs text-gray-400 hover:text-gray-600 shrink-0"
                            >
                              Отмена
                            </button>
                          </div>
                        ) : (
                          list !== 'past' && canEditEvents && ownsVenue(v.id) ? (
                          <button
                            onClick={() => { setEditingSlugId(v.id); setEditingSlugValue(v.slug); }}
                            className="text-xs text-gray-400 hover:text-brand font-mono mt-1.5 truncate block"
                            title="Изменить слаг"
                          >
                            /e/{v.slug}
                          </button>
                          ) : (
                            <span className="text-xs text-gray-400 font-mono mt-1.5 truncate block">
                              /e/{v.slug}
                            </span>
                          )
                        )}
                      </div>
                    </div>
                    <div className="event-actions">
                      {list !== 'draft' && <EventActionGroup title="Билеты и вход">
                        {auth.can('tickets.view') && (
                          <button onClick={() => { setFilterVenueId(v.id); setTab('tickets'); }}>Билеты</button>
                        )}
                        {auth.can('tickets.export') && auth.can('tickets.view') && ownsVenue(v.id) && (
                          <button onClick={() => setGuests(v)}>Список гостей</button>
                        )}
                        {canManage && (
                          <button onClick={() => setCheckinPassesVenue(v)}>Ссылка контролёру</button>
                        )}
                      </EventActionGroup>}
                      <EventActionGroup title="Страница">
                        {canManage && <button onClick={() => startEditVenue(v)}>Редактировать</button>}
                        {canManage && (
                          <label>
                            <input
                              type="file"
                              accept="image/*"
                              className="sr-only"
                              disabled={uploadingPosterId === v.id}
                              onChange={e => {
                                const file = e.target.files?.[0];
                                if (file) uploadPoster(v.id, file);
                                e.target.value = '';
                              }}
                            />
                            {uploadingPosterId === v.id ? 'Загрузка...' : v.posterImage ? 'Сменить постер' : 'Загрузить постер'}
                          </label>
                        )}
                        {list !== 'past' && v.active && (
                          <button onClick={() => copyRegistrationLink(v.slug)}>Скопировать ссылку</button>
                        )}
                        {list === 'past' && canCreateEvents && canEditEvents && ownsVenue(v.id) &&
                          <button onClick={() => requestConfirm('Создать копию?',
                            'Скопируем описание, контакты, постер, цены и схему зала в скрытый черновик без даты и билетов.', async () => {
                              try {
                                const copy = await adminRequest<Venue>('venues/' + v.id + '/duplicate','POST');
                                setVenues(prev => [copy,...prev]);
                                setVenueSearch('');
                                setList(eventTiming(copy));
                                startEditVenue(copy);
                              } catch (e) { toast.error(errMsg(e)); }
                            })}>Дублировать</button>}
                      </EventActionGroup>
                      {canManage && (
                        <EventActionGroup title="Продажи и статус">
                          {!v.generalAdmission && !v.salesDisabled && (
                            <button onClick={() => { setSelectedVenueId(v.id); setTab('gridmap'); }}>Схема и цены</button>
                          )}
                          <button onClick={() => toggleVenueActive(v.id, !v.active)}>
                            {v.active ? 'Скрыть' : 'Опубликовать'}
                          </button>
                          {list === 'draft' ? (
                            <button className="text-red-600" onClick={() => setPendingConfirm({
                              title: 'Удалить черновик?',
                              message: 'Черновик «' + v.name + '» и его схема зала будут удалены без возможности восстановления.',
                              cancelLabel: 'Назад',
                              confirmLabel: 'Удалить',
                              onConfirm: async () => {
                                try {
                                  await adminRequest('venues/' + v.id + '/draft', 'DELETE');
                                  setVenues(prev => prev.filter(item => item.id !== v.id));
                                  if (selectedVenueId === v.id) setSelectedVenueId('');
                                  if (editingVenueId === v.id) setEditingVenueId(null);
                                  toast.success('Черновик удалён');
                                } catch (e) { toast.error(errMsg(e)); }
                              },
                            })}>Удалить черновик</button>
                          ) : <button className="text-red-600" onClick={() => setPendingConfirm({
                            title: 'Отменить мероприятие?',
                            message: '«' + v.name + '» исчезнет с сайта и перейдёт в архив без возможности восстановления. Ссылки для контролёров и доступа к списку гостей перестанут работать. Билеты сохранятся. Уведомить гостей и оформить возвраты нужно отдельно. Если нужно временно убрать страницу с сайта, выберите «Скрыть».',
                            cancelLabel: 'Назад',
                            confirmLabel: 'Да, отменить',
                            onConfirm: async () => {
                              try {
                                const updated = await adminRequest<Venue>('venues/' + v.id + '/cancel','POST');
                                setVenues(prev => prev.map(item => item.id === v.id ? updated : item));
                                toast.success('Мероприятие в архиве');
                              } catch (e) { toast.error(errMsg(e)); }
                            },
                          })}>Отменить мероприятие</button>}
                        </EventActionGroup>
                      )}
                    </div>
                  </div>
                </div>
                );
              })}
            </div>
          </div>
        )}

        {/* TICKETS TAB */}
        {tab === 'tickets' && (
          <div className="space-y-4">
            <PaymentIssuesPanel
              currency={ticketCurrency}
              canRefund={venueId => canRefundTickets && ownsVenue(venueId)}
              refreshKey={paymentIssuesKey}
            />
            <div className="flex gap-2">
              <select
                className="flex-1 border border-gray-300 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
                value={filterVenueId}
                onChange={e => setFilterVenueId(e.target.value)}
              >
                <option value="">Все мероприятия</option>
                {venues.map(v => (
                  <option key={v.id} value={v.id}>{v.name}</option>
                ))}
              </select>
              <button
                onClick={loadTickets}
                disabled={ticketsLoading}
                className="px-3 py-2 bg-gray-200 rounded-lg hover:bg-gray-300 text-sm transition-colors disabled:opacity-50"
              >
                {ticketsLoading ? '...' : '↻'}
              </button>
            </div>

            {/* Status filter chips */}
            <div className="flex gap-2 flex-wrap">
              {TICKET_FILTERS.map(({ value, label }) => {
                const count = ticketCounts[value as keyof typeof ticketCounts] ?? ticketCounts.ALL;
                const isActive = ticketFilter === value;
                return (
                  <button
                    key={value}
                    onClick={() => setTicketFilter(value)}
                    className={`px-3 py-1.5 rounded-full text-sm font-medium transition-colors ${
                      isActive
                        ? 'bg-brand text-neutral-950'
                        : 'bg-white text-gray-600 hover:bg-gray-100 shadow-sm'
                    }`}
                  >
                    {label}
                    <span className={`ml-1.5 text-xs ${isActive ? 'text-neutral-950/60' : 'text-gray-400'}`}>
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {ticketsLoading && (
              <div className="text-center text-gray-400 py-10">Загрузка...</div>
            )}

            {!ticketsLoading && displayedGroups.length === 0 && (
              <div className="text-center text-gray-400 py-10">Нет билетов</div>
            )}

            <div className="space-y-3">
              {displayedGroups.map(group => {
                if (group.tickets.length === 1) {
                  const t = group.tickets[0];
                  const badge = STATUS_STYLE[t.status];
                  return (
                    <div key={group.key} className="bg-white rounded-xl shadow-sm p-4 space-y-3" data-testid={`ticket-card-${group.key}`}>
                      <div className="flex justify-between items-start">
                        <div>
                          <div className="font-semibold text-gray-800">{t.name}</div>
                          <div className="text-sm text-gray-500">
                            {t.phone}{t.email && ` · ${t.email}`} · {t.zoneName}
                            {t.depositInfo && <span className="block">{t.depositInfo}</span>}
                            {t.tableNumber != null && t.seatNumber != null
                              ? ` · ${t.tableNumber}/${t.seatNumber}`
                              : t.seatNumber != null ? ` · ${t.seatNumber}` : ''}
                            {' · '}<TicketAmount ticket={t} currency={ticketCurrency} />
                          </div>
                          <div className="text-xs text-gray-400 mt-0.5">Куплен {formatPurchaseTime(t.createdAt)}</div>
                          {t.emailDelivery && (
                            <div className={`text-xs mt-0.5 font-medium ${EMAIL_STATUS_STYLE[t.emailDelivery.status].className}`}>
                              {EMAIL_STATUS_STYLE[t.emailDelivery.status].label}
                            </div>
                          )}
                          {t.status === 'CONFIRMED' && t.email && !t.emailDelivery && (
                            <div className="text-xs mt-0.5 text-gray-400">Email ещё не в очереди</div>
                          )}
                        </div>
                        <span className={`text-xs px-2 py-1 rounded-full shrink-0 font-medium ${badge.className}`}>
                          {badge.label}
                        </span>
                      </div>

                      {t.receiptLink && (
                        <button
                          type="button"
                          onClick={() => openReceipt(t.id)}
                          className="text-sm text-brand hover:underline block text-left"
                        >
                          Открыть чек →
                        </button>
                      )}

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          onClick={() => copyTicketLink(t.id)}
                          className="text-sm text-brand hover:underline text-left"
                        >
                          Скопировать ссылку на билет
                        </button>
                        {canRefundTickets && ownsVenue(t.venueId) && refundableTickets([t]).length > 0 && (
                          <button
                            type="button"
                            onClick={() => setRefundTickets([t])}
                            data-testid="ticket-refund"
                            className={REFUND_BUTTON}
                          >
                            Вернуть деньги
                          </button>
                        )}
                      </div>

                      <div className="flex gap-2 empty:hidden">
                        {canEditTickets && ownsVenue(t.venueId) && (t.status === 'PENDING' || t.status === 'BOOKED') && (
                          <>
                            <button
                              onClick={() => handleTicketStatus(t.id, 'CONFIRMED')}
                              className="flex-1 py-2 bg-brand text-neutral-950 rounded-xl font-semibold hover:bg-brand-hover transition-colors text-sm"
                            >
                              Подтвердить
                            </button>
                            <button
                              onClick={() => handleTicketStatus(t.id, 'REJECTED')}
                              className="flex-1 py-2 bg-red-600 text-white rounded-xl font-semibold hover:bg-red-700 transition-colors text-sm"
                            >
                              Отклонить
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  );
                }

                // Group of tickets sharing a groupId — status/email changes always
                // cascade to every member on the backend, so members share one
                // status badge and one confirm/reject action.
                const primary = group.tickets[0];
                const badge = groupBadge(group.tickets);
                const totalPrice = group.tickets.reduce((sum, t) => sum + t.price, 0);
                const listPrice = group.tickets.reduce((sum, t) => sum + (t.listPrice ?? t.price), 0);
                const groupPromo = group.tickets.find(t => t.promoCode)?.promoCode;
                const zoneNames = [...new Set(group.tickets.map(t => t.zoneName))].join(', ');
                const isExpanded = expandedGroups.has(group.key);

                return (
                  <div key={group.key} className="bg-white rounded-xl shadow-sm p-4 space-y-3" data-testid={`ticket-card-${group.key}`}>
                    <button
                      type="button"
                      onClick={() => toggleGroupExpanded(group.key)}
                      className="w-full flex justify-between items-start text-left"
                    >
                      <div>
                        <div className="font-semibold text-gray-800 flex items-center gap-1.5">
                          <span className={`inline-block text-gray-400 transition-transform ${isExpanded ? 'rotate-90' : ''}`}>
                            ›
                          </span>
                          Групповой билет · {group.tickets.length} чел.
                        </div>
                        <div className="text-sm text-gray-500">
                          {primary.phone}{primary.email && ` · ${primary.email}`} · {zoneNames} ·{' '}
                          {listPrice > totalPrice && (
                            <span className="line-through text-gray-300 mr-1">{formatPrice(listPrice, ticketCurrency)}</span>
                          )}
                          {formatPrice(totalPrice, ticketCurrency)}
                          {groupPromo ? ` · ${groupPromo}` : ''}
                        </div>
                        <div className="text-xs text-gray-400 mt-0.5">Куплен {formatPurchaseTime(primary.createdAt)}</div>
                        {primary.emailDelivery && (
                          <div className={`text-xs mt-0.5 font-medium ${EMAIL_STATUS_STYLE[primary.emailDelivery.status].className}`}>
                            {EMAIL_STATUS_STYLE[primary.emailDelivery.status].label}
                          </div>
                        )}
                        {primary.status === 'CONFIRMED' && primary.email && !primary.emailDelivery && (
                          <div className="text-xs mt-0.5 text-gray-400">Email ещё не в очереди</div>
                        )}
                      </div>
                      <span className={`text-xs px-2 py-1 rounded-full shrink-0 font-medium ${badge.className}`}>
                        {badge.label}
                      </span>
                    </button>

                    {isExpanded && (
                      <div className="space-y-2 border-t border-gray-100 pt-3">
                        {group.tickets.map(t => (
                          <div key={t.id} className="flex justify-between items-center gap-2 text-sm">
                            <div>
                              <div className="text-gray-700 font-medium">{t.name}</div>
                              <div className="text-gray-400 text-xs">
                                {t.zoneName}
                                {t.depositInfo && <span className="block">{t.depositInfo}</span>}
                                {t.tableNumber != null && t.seatNumber != null
                                  ? ` · ${t.tableNumber}/${t.seatNumber}`
                                  : t.seatNumber != null ? ` · ${t.seatNumber}` : ''}
                                {' · '}<TicketAmount ticket={t} currency={ticketCurrency} />
                              </div>
                            </div>
                            <div className="flex items-center gap-3 shrink-0">
                              <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${STATUS_STYLE[t.status].className}`}>
                                {STATUS_STYLE[t.status].label}
                              </span>
                              {t.receiptLink && (
                                <button
                                  type="button"
                                  onClick={() => openReceipt(t.id)}
                                  className="text-brand hover:underline text-xs"
                                >
                                  Чек
                                </button>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        onClick={() => copyTicketLink(group.key)}
                        className="text-sm text-brand hover:underline text-left"
                      >
                        Скопировать ссылку на билет
                      </button>
                      {canRefundTickets && ownsVenue(primary.venueId) && refundableTickets(group.tickets).length > 0 && (
                        <button
                          type="button"
                          onClick={() => setRefundTickets(group.tickets)}
                          data-testid="group-refund"
                          className={REFUND_BUTTON}
                        >
                          Вернуть деньги
                        </button>
                      )}
                    </div>

                    {canEditTickets && ownsVenue(primary.venueId) && (primary.status === 'PENDING' || primary.status === 'BOOKED') && (
                      <div className="flex gap-2">
                        <button
                          onClick={() => handleTicketStatus(primary.id, 'CONFIRMED')}
                          className="flex-1 py-2 bg-brand text-neutral-950 rounded-xl font-semibold hover:bg-brand-hover transition-colors text-sm"
                        >
                          Подтвердить группу
                        </button>
                        <button
                          onClick={() => handleTicketStatus(primary.id, 'REJECTED')}
                          className="flex-1 py-2 bg-red-600 text-white rounded-xl font-semibold hover:bg-red-700 transition-colors text-sm"
                        >
                          Отклонить группу
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* GRID MAP TAB */}
        {tab === 'gridmap' && (
          <div className="space-y-4">
            <select
              className="w-full border border-gray-300 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
              value={selectedVenueId}
              onChange={e => setSelectedVenueId(e.target.value)}
            >
              <option value="">Выберите мероприятие</option>
              {editableVenues.map(v => (
                <option key={v.id} value={v.id}>{v.name}</option>
              ))}
            </select>

            {selectedVenue && !selectedVenue.active && <div className="flex flex-wrap justify-between gap-3 p-3 rounded-lg bg-white">
              <span>{selectedVenue.draft ? 'Черновик' : 'Скрыто'} · перед публикацией сохраните схему</span>
              <button className="font-semibold" onClick={() => void toggleVenueActive(selectedVenue.id, true)}>Опубликовать</button>
            </div>}
            {selectedVenue?.generalAdmission && (
              <p className="text-sm text-gray-500 text-center py-8 bg-white rounded-2xl shadow-sm px-4">
                У этого мероприятия продажа без выбора мест — схема зала не используется.
                Цена и количество билетов задаются в карточке мероприятия («Редактировать»).
              </p>
            )}

            {selectedVenueId && selectedVenue && !selectedVenue.generalAdmission && (
              <GridMapEditor
                key={selectedVenueId}
                venue={selectedVenue}
                onVenueUpdated={updated => setVenues(vs => vs.map(v => v.id === updated.id ? updated : v))}
              />
            )}

            {selectedVenueId && !selectedVenue && (
              <p className="text-sm text-gray-400 text-center py-8">Загрузка...</p>
            )}
          </div>
        )}

        {/* STATS TAB */}
        {tab === 'promos' && (
          <PromosTab
            venues={venues}
            canEdit={canEditEvents}
            canDelete={canDeleteTemplates}
            canManageGlobal={auth.admin?.isSuperAdmin ?? false}
            ownsVenue={ownsVenue}
          />
        )}

        {tab === 'dashboard' && auth.can('stats.view') && <SalesDashboard />}
        {tab === 'stats' && <StatsTab venues={venues} />}

        {tab === 'users' && auth.can('users.view') && <UsersTab auth={auth} />}
        {tab === 'roles' && auth.can('roles.view') && <RolesTab auth={auth} />}
        {tab === 'logs' && auth.admin?.isSuperAdmin && <LogsTab />}
        {tab === 'audit' && auth.can('audit.view') && <AuditTab auth={auth} />}
          </>
        )}
      </div>

      {showPasswordDialog && (
        <ChangePasswordDialog onClose={() => setShowPasswordDialog(false)} />
      )}

      {guests && <GuestDialog venue={guests} close={() => setGuests(null)} />}
      {checkinPassesVenue && (
        <CheckinPassesDialog venue={checkinPassesVenue} onClose={() => setCheckinPassesVenue(null)} />
      )}

      {refundTickets && (
        <RefundDialog
          tickets={refundTickets}
          currency={ticketCurrency}
          onClose={() => setRefundTickets(null)}
          onRefunded={loadTickets}
        />
      )}

      {pendingConfirm && (
        <ConfirmDialog
          title={pendingConfirm.title}
          message={pendingConfirm.message}
          confirmLabel={pendingConfirm.confirmLabel}
          cancelLabel={pendingConfirm.cancelLabel}
          danger={pendingConfirm.danger}
          onConfirm={() => { pendingConfirm.onConfirm(); setPendingConfirm(null); }}
          onCancel={() => setPendingConfirm(null)}
        />
      )}
    </div>
    </div>
    </AdminLoginGate>
  );
}
