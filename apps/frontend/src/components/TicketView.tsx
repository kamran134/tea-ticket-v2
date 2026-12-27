import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { QRCodeSVG } from 'qrcode.react';
import { api, ApiError, reportPayment } from '../services/api';
import { toast } from '../services/toast';
import { translateApiError } from '../i18n/apiErrors';
import { formatEventDateTime } from '../i18n/format';
import type {
  PublicTicket,
  TicketStatus,
  Currency,
  TicketEmailDelivery,
  TicketEmailDeliveryStatus,
  TicketEvent,
  TicketPaymentReview,
} from '../types';
import { formatPrice } from '../types';
import { readMetaAttribution, trackAddPaymentInfo, trackPurchase } from '../lib/analytics';
import { BackLink } from './BackLink';
import { PublicLayout } from './PublicLayout';
import { SupportContact } from './SupportContact';
import { SaveLinkLeaveDialog } from './SaveLinkLeaveDialog';
import {
  attachTicketLeaveGuard,
  forgetUnsavedTicketLink,
  hasUnsavedTicketLink,
  isFreshTicketUrl,
  rememberUnsavedTicketLink,
} from '../lib/ticketLinkGuard';

const TERMINAL_PAYMENT_STATUSES = new Set(['SUCCEEDED', 'FAILED', 'CANCELLED', 'EXPIRED', 'REQUIRES_REVIEW']);

function formatCountdown(ms: number): string {
  if (ms <= 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const min = Math.floor(totalSec / 60);
  const sec = totalSec % 60;
  return `${min}:${sec.toString().padStart(2, '0')}`;
}

function isHoldExpired(ticket: PublicTicket): boolean {
  if (ticket.status !== 'BOOKED' || !ticket.expiresAt) return false;
  return new Date(ticket.expiresAt).getTime() <= Date.now();
}

async function reloadTicket(id: string): Promise<{
  ticket: PublicTicket;
  members: PublicTicket[] | null;
  currency: Currency;
  emailDelivery: TicketEmailDelivery | null;
  event: TicketEvent | null;
  paymentReview?: TicketPaymentReview | null;
}> {
  return api.getTicket(id);
}

const STATUS_COLORS: Record<TicketStatus, string> = {
  BOOKED: 'bg-yellow-100 text-yellow-800',
  PENDING: 'bg-amber-100 text-amber-800',
  CONFIRMED: 'bg-green-500/10 text-green-600 dark:text-green-400',
  REJECTED: 'bg-red-100 text-red-800',
  EXPIRED: 'bg-gray-100 text-gray-700',
  REFUNDED: 'bg-purple-100 text-purple-800',
};

const EMAIL_STATUS_COLORS: Record<TicketEmailDeliveryStatus, string> = {
  PENDING: 'text-amber-700',
  PROCESSING: 'text-amber-700',
  ACCEPTED: 'text-brand',
  DELIVERED: 'text-green-600 dark:text-green-400',
  BOUNCED: 'text-red-700',
  COMPLAINED: 'text-red-700',
  FAILED: 'text-red-700',
};

/** Mentions the email only when it was sent or is on its way: an unpaid booking gets none. */
function leaveMessageKey(email: TicketEmailDeliveryStatus | undefined) {
  switch (email) {
    case 'ACCEPTED':
    case 'DELIVERED':
      return 'ticket.saveLinkLeaveMessageEmailed';
    case 'PENDING':
    case 'PROCESSING':
      return 'ticket.saveLinkLeaveMessageEmailSoon';
    default:
      return 'ticket.saveLinkLeaveMessage';
  }
}

export function TicketView() {
  const { t } = useTranslation();
  const [ticket, setTicket] = useState<PublicTicket | null>(null);
  const [members, setMembers] = useState<PublicTicket[]>([]);
  const [currency, setCurrency] = useState<Currency>('₼');
  const [emailDelivery, setEmailDelivery] = useState<TicketEmailDelivery | null>(null);
  const [event, setEvent] = useState<TicketEvent | null>(null);
  const [paymentReview, setPaymentReview] = useState<TicketPaymentReview | null>(null);
  const [copied, setCopied] = useState(false);
  const [paying, setPaying] = useState(false);
  const [pollingPayment, setPollingPayment] = useState(false);
  const [paymentMessage, setPaymentMessage] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [holdCountdown, setHoldCountdown] = useState<string | null>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const pollTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bumped on every start/stop; a poll whose request resolves after its session
  // ended (StrictMode remount, overlapping tick) must not act on the result.
  const pollSessionRef = useRef(0);
  const allowLeaveRef = useRef(false);
  const linkUnsavedRef = useRef(false);

  const params = new URLSearchParams(window.location.search);
  const ticketId = params.get('id') ?? params.get('checkoutId');

  const [linkUnsaved, setLinkUnsaved] = useState(() =>
    Boolean(ticketId && (isFreshTicketUrl() || hasUnsavedTicketLink(ticketId))),
  );
  const [leavePrompt, setLeavePrompt] = useState(false);
  const pendingLeaveUrl = useRef<string | null>(null);

  const ticketUrl = `${window.location.origin}/ticket?id=${ticketId ?? ''}`;

  const canShare = typeof navigator !== 'undefined' && 'share' in navigator;

  const statusLabels = useMemo(() => ({
    BOOKED: t('ticket.statusBooked'),
    PENDING: t('ticket.statusPending'),
    CONFIRMED: t('ticket.statusConfirmed'),
    REJECTED: t('ticket.statusRejected'),
    EXPIRED: t('ticket.statusExpired'),
    REFUNDED: t('ticket.statusRefunded'),
  }), [t]);

  const emailStatusLabels = useMemo(() => ({
    PENDING: t('ticket.emailPending', { email: emailDelivery?.recipient ?? '' }),
    PROCESSING: t('ticket.emailProcessing'),
    ACCEPTED: t('ticket.emailAccepted'),
    DELIVERED: t('ticket.emailDelivered', { email: emailDelivery?.recipient ?? '' }),
    BOUNCED: t('ticket.emailBounced'),
    COMPLAINED: t('ticket.emailComplained'),
    FAILED: t('ticket.emailFailed'),
  }), [t, emailDelivery?.recipient]);

  useEffect(() => {
    document.title = t('titles.ticket');
  }, [t]);

  const applyTicketData = useCallback((data: {
    ticket: PublicTicket;
    members: PublicTicket[] | null;
    currency: Currency;
    emailDelivery?: TicketEmailDelivery | null;
    event?: TicketEvent | null;
    paymentReview?: TicketPaymentReview | null;
  }) => {
    setTicket(data.ticket);
    setCurrency(data.currency);
    if (data.members) setMembers(data.members);
    setEmailDelivery(data.emailDelivery ?? null);
    setEvent(data.event ?? null);
    setPaymentReview(data.paymentReview ?? null);
  }, []);

  const stopPolling = useCallback(() => {
    pollSessionRef.current += 1;
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    if (pollTimeoutRef.current) {
      clearTimeout(pollTimeoutRef.current);
      pollTimeoutRef.current = null;
    }
    setPollingPayment(false);
  }, []);

  const startPaymentPolling = useCallback((paymentId: string, returnToken: string, id: string) => {
    stopPolling();
    setPollingPayment(true);
    setPaymentMessage(t('ticket.checkingPayment'));
    const session = pollSessionRef.current;
    let inFlight = false;
    let reportedError = false;
    reportPayment(paymentId, returnToken, 'returned');

    const poll = async () => {
      if (inFlight || session !== pollSessionRef.current) return;
      inFlight = true;
      try {
        const status = await api.getPaymentStatus(paymentId, returnToken);
        if (session !== pollSessionRef.current) return;
        if (status.ticketsConfirmed || status.status === 'SUCCEEDED') {
          reportPayment(paymentId, returnToken, 'confirmed');
          stopPolling();
          setPaymentMessage(null);
          const fresh = await reloadTicket(id);
          applyTicketData(fresh);
          // ticketsConfirmed alone may be a manual confirmation by an admin, not a payment.
          if (status.status === 'SUCCEEDED' && fresh.event) {
            trackPurchase(paymentId, {
              slug: fresh.event.slug,
              value: Number(status.amount),
              quantity: fresh.members?.length || 1,
            });
          }
          toast.success(t('ticket.paymentSuccess'));
          window.history.replaceState(null, '', `/ticket?id=${id}`);
          return;
        }
        if (TERMINAL_PAYMENT_STATUSES.has(status.status) && status.status !== 'SUCCEEDED') {
          stopPolling();
          if (status.status === 'REQUIRES_REVIEW') {
            setPaymentMessage(null);
            applyTicketData(await reloadTicket(id));
          } else if (status.status === 'CANCELLED') {
            setPaymentMessage(t('ticket.paymentCancelled'));
          } else {
            setPaymentMessage(t('ticket.paymentFailed'));
          }
          window.history.replaceState(null, '', `/ticket?id=${id}`);
        }
      } catch {
        if (!reportedError && session === pollSessionRef.current) {
          reportedError = true;
          reportPayment(paymentId, returnToken, 'pollError');
        }
        // keep polling until timeout
      } finally {
        inFlight = false;
      }
    };

    void poll();
    pollRef.current = setInterval(() => { void poll(); }, 2000);
    pollTimeoutRef.current = setTimeout(() => {
      reportPayment(paymentId, returnToken, 'timeout');
      stopPolling();
    }, 120_000);
  }, [applyTicketData, stopPolling, t]);

  useEffect(() => {
    if (!ticketId) return;
    let cancelled = false;
    setLoadError(null);

    reloadTicket(ticketId).then(data => {
      if (!cancelled) applyTicketData(data);
    }).catch(err => {
      if (!cancelled) setLoadError(err);
    });

    const urlParams = new URLSearchParams(window.location.search);
    const paymentId = urlParams.get('paymentId');
    const returnToken = urlParams.get('returnToken');

    if (paymentId && returnToken) {
      startPaymentPolling(paymentId, returnToken, ticketId);
    }

    if (urlParams.get('new') === '1') {
      rememberUnsavedTicketLink(ticketId);
      setLinkUnsaved(true);
      window.history.replaceState(null, '', `/ticket?id=${ticketId}`);
      toast.success(t('ticket.saveLink'));
    }

    return () => {
      cancelled = true;
      stopPolling();
    };
  }, [ticketId, applyTicketData, startPaymentPolling, stopPolling, t]);

  useEffect(() => {
    if (!ticket?.expiresAt || ticket.status !== 'BOOKED') {
      setHoldCountdown(null);
      return;
    }

    const update = () => {
      const remaining = new Date(ticket.expiresAt!).getTime() - Date.now();
      setHoldCountdown(formatCountdown(remaining));
    };

    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [ticket?.expiresAt, ticket?.status]);

  const handlePay = async () => {
    if (!ticket) return;
    if (isHoldExpired(ticket)) {
      const msg = t('errors.bookingExpired');
      setPaymentMessage(msg);
      toast.error(msg);
      return;
    }
    setPaying(true);
    setPaymentMessage(null);
    try {
      const payment = await api.createPayment(ticket.id, readMetaAttribution());
      if (event) {
        trackAddPaymentInfo(payment.paymentId, {
          slug: event.slug,
          value: Number(payment.amount),
          quantity: members.length || 1,
        });
      }
      allowLeaveRef.current = true;
      reportPayment(payment.paymentId, payment.returnToken, 'redirect');
      try {
        window.location.href = payment.redirectUrl;
      } catch (err) {
        reportPayment(payment.paymentId, payment.returnToken, 'redirectError');
        throw err;
      }
    } catch (err) {
      const msg = translateApiError(err, 'ticket.paymentStartError');
      setPaymentMessage(msg);
      toast.error(msg);
      setPaying(false);
    }
  };

  const markLinkSaved = useCallback(() => {
    if (ticketId) forgetUnsavedTicketLink(ticketId);
    setLinkUnsaved(false);
  }, [ticketId]);

  const copyTicketLink = useCallback((): Promise<boolean> => {
    return navigator.clipboard.writeText(ticketUrl).then(() => {
      setCopied(true);
      markLinkSaved();
      toast.success(t('ticket.linkCopied'));
      setTimeout(() => setCopied(false), 2000);
      return true;
    }).catch(() => false);
  }, [ticketUrl, markLinkSaved, t]);

  const handleCopy = () => {
    void copyTicketLink().then(ok => {
      if (!ok) return;
      pendingLeaveUrl.current = null;
      setLeavePrompt(false);
    });
  };

  const handleShare = () => {
    navigator.share({ url: ticketUrl }).then(() => {
      markLinkSaved();
    }).catch(() => {});
  };

  const stayOnTicket = useCallback(() => {
    pendingLeaveUrl.current = null;
    setLeavePrompt(false);
  }, []);

  const leaveWithoutCopy = useCallback(() => {
    const next = pendingLeaveUrl.current;
    pendingLeaveUrl.current = null;
    setLeavePrompt(false);
    if (!next) return;
    allowLeaveRef.current = true;
    window.location.href = next;
  }, []);

  const copyAndLeave = useCallback(() => {
    const next = pendingLeaveUrl.current;
    void copyTicketLink().then(ok => {
      if (!ok) return;
      pendingLeaveUrl.current = null;
      setLeavePrompt(false);
      if (next) {
        allowLeaveRef.current = true;
        window.location.href = next;
      }
    });
  }, [copyTicketLink]);

  linkUnsavedRef.current = linkUnsaved;

  useEffect(() => {
    if (!ticketId || !linkUnsaved) return;
    return attachTicketLeaveGuard({
      ticketId,
      isEnabled: () => linkUnsavedRef.current,
      allowLeave: allowLeaveRef,
      onPrompt: nextUrl => {
        if (nextUrl) pendingLeaveUrl.current = nextUrl;
        setLeavePrompt(true);
      },
    });
  }, [ticketId, linkUnsaved]);

  useEffect(() => {
    if (!leavePrompt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') stayOnTicket();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [leavePrompt, stayOnTicket]);

  const leaveDialog = leavePrompt ? (
    <SaveLinkLeaveDialog
      title={t('ticket.saveLinkLeaveTitle')}
      message={t(leaveMessageKey(emailDelivery?.status))}
      copyLabel={t('ticket.copyLink')}
      stayLabel={t('ticket.saveLinkStay')}
      leaveLabel={t('ticket.saveLinkLeaveAnyway')}
      onCopy={copyAndLeave}
      onStay={stayOnTicket}
      onLeave={leaveWithoutCopy}
    />
  ) : null;

  if (!ticket) {
    const urlParams = new URLSearchParams(window.location.search);
    const hasReturnParams = urlParams.get('paymentId') && urlParams.get('returnToken');
    const notFound = loadError instanceof ApiError && loadError.code === 'TICKET_NOT_FOUND';
    const unresolved = !ticketId
      || loadError != null
      || Boolean(hasReturnParams && !urlParams.get('id') && !urlParams.get('checkoutId'));
    return (
      <PublicLayout>
        <div className="flex-1 flex items-center justify-center p-4">
          {notFound ? (
            <div className="text-center max-w-md">
              <div className="text-4xl mb-2">🔍</div>
              <h1 className="text-xl font-semibold text-gray-700">{t('ticket.notFoundTitle')}</h1>
              <p className="text-gray-500 mt-1">{t('ticket.notFoundHint')}</p>
              <SupportContact className="mt-4" />
              <a href="/" className="inline-block mt-4 text-brand hover:underline">{t('common.toAfisha')}</a>
            </div>
          ) : (
            <div className="flex flex-col items-center gap-3 text-center text-gray-400">
              <p>
                {unresolved
                  ? (loadError != null ? t('common.unknownError') : t('ticket.ticketResolveError'))
                  : t('common.loading')}
              </p>
              {unresolved && <SupportContact />}
            </div>
          )}
        </div>
        {leaveDialog}
      </PublicLayout>
    );
  }

  const roster = members.length > 0 ? members : [ticket];
  const groupStillValid = roster.some(m => m.status === 'CONFIRMED');
  const holdExpired = isHoldExpired(ticket);
  const displayStatus: TicketStatus = holdExpired ? 'EXPIRED' : ticket.status;
  const pricedTickets = members.length > 0 ? members : [ticket];
  const payTotal = pricedTickets.reduce((sum, item) => sum + item.price, 0);
  const listTotal = pricedTickets.reduce((sum, item) => sum + (item.listPrice ?? item.price), 0);
  const promoCode = pricedTickets.find(item => item.promoCode)?.promoCode ?? null;
  const hasDiscount = listTotal - payTotal > 0.001;
  const showSaveLink =
    displayStatus === 'BOOKED' || displayStatus === 'PENDING' || displayStatus === 'CONFIRMED';

  return (
    <PublicLayout>
      <div data-testid="ticket-page" className="flex-1 p-4">
      <div className="max-w-md mx-auto space-y-4">
        <BackLink href="/" label={t('common.toAfisha')} />
        {event && (
          <div>
            <a
              href={`/e/${encodeURIComponent(event.slug)}`}
              className="text-lg font-bold text-brand hover:underline"
            >
              {event.name}
            </a>
            <p className="text-sm text-gray-500">{formatEventDateTime(event.date)}</p>
          </div>
        )}
        <div className="bg-white rounded-2xl shadow-lg p-6">
          <div className="flex justify-between items-start mb-3">
            <div>
              <h1 className="text-xl font-bold text-gray-800">{ticket.name}</h1>
              <p className="text-gray-500 text-sm">
                {ticket.tableNumber != null && ticket.seatNumber != null
                  ? `${ticket.zoneName} · ${t('register.placeLine', { table: ticket.tableNumber, seat: ticket.seatNumber })}`
                  : ticket.seatNumber != null
                    ? `${ticket.zoneName} · ${t('register.seatLine', { number: ticket.seatNumber })}`
                    : ticket.tableNumber != null
                      ? `${ticket.zoneName} · ${t('register.tableLine', { number: ticket.tableNumber })}`
                      : ticket.zoneName}
                {ticket.depositInfo && <span className="block">{ticket.depositInfo}</span>}
              </p>
              <span data-testid="ticket-number" className="sr-only">{ticket.groupId ?? ticket.id}</span>
            </div>
            <span
              data-testid="ticket-status"
              data-ticket-status={displayStatus}
              className={`px-3 py-1 rounded-full text-sm font-medium ${STATUS_COLORS[displayStatus]}`}
            >
              {statusLabels[displayStatus]}
            </span>
          </div>
          <div className="text-sm text-gray-600 space-y-0.5 mt-1">
            {ticket.phone && <div>{t('common.phone')}: {ticket.phone}</div>}
            {ticket.email && <div>{t('common.email')}: {ticket.email}</div>}
            {emailDelivery && (
              <div className={EMAIL_STATUS_COLORS[emailDelivery.status]}>
                {emailStatusLabels[emailDelivery.status]}
                {emailDelivery.status === 'ACCEPTED' && (
                  <span className="text-gray-400">{t('ticket.emailCheckSpam')}</span>
                )}
              </div>
            )}
          </div>
          <div className="mt-3 pt-3 border-t border-gray-100 space-y-1">
            {hasDiscount && (
              <>
                <div className="flex justify-between text-sm text-gray-400">
                  <span>{t('ticket.promoSubtotal')}</span>
                  <span className="line-through">{formatPrice(listTotal, currency)}</span>
                </div>
                <div className="flex justify-between text-sm text-brand">
                  <span>{t('ticket.promoDiscount', { code: promoCode ?? '' })}</span>
                  <span>−{formatPrice(listTotal - payTotal, currency)}</span>
                </div>
              </>
            )}
            <div className="flex justify-between items-center">
              <span className="text-sm text-gray-500">
                {members.length > 1 ? `${t('common.total')} · ${t('common.people', { count: members.length })}` : t('common.cost')}
              </span>
              <span data-testid="ticket-total" className="text-xl font-bold text-brand">
                {formatPrice(payTotal, currency)}
              </span>
            </div>
          </div>
        </div>

        {showSaveLink && (
          <div className="bg-white rounded-2xl shadow-sm px-5 py-3 flex items-center justify-between gap-3">
            <div className="min-w-0">
              <p className="text-sm font-medium text-gray-700">{t('ticket.saveLink')}</p>
              <p className="text-xs text-gray-400 truncate">{ticketUrl}</p>
            </div>
            <div className="flex gap-2 shrink-0">
              <button
                onClick={handleCopy}
                title={t('ticket.copyLink')}
                className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 transition-colors"
              >
                {copied ? (
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" className="text-brand">
                    <polyline points="20 6 9 17 4 12" />
                  </svg>
                ) : (
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-gray-600">
                    <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                    <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
                  </svg>
                )}
              </button>
              {canShare && (
                <button
                  onClick={handleShare}
                  title={t('ticket.share')}
                  className="p-2 rounded-xl bg-gray-100 hover:bg-gray-200 transition-colors"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-gray-600">
                    <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8" />
                    <polyline points="16 6 12 2 8 6" />
                    <line x1="12" y1="2" x2="12" y2="15" />
                  </svg>
                </button>
              )}
            </div>
          </div>
        )}

          {ticket.status === 'BOOKED' && !paymentReview && (
          <div
            data-payment-status={pollingPayment ? 'PROCESSING' : holdExpired ? 'EXPIRED' : 'CREATED'}
            className={`rounded-2xl p-6 text-center space-y-4 border ${
            holdExpired
              ? 'bg-gray-50 border-gray-300'
              : 'bg-yellow-50 border-yellow-200'
          }`}>
            <div className="text-4xl mb-1">{holdExpired ? '⌛' : '🕐'}</div>
            <h2 className={`font-semibold ${holdExpired ? 'text-gray-700' : 'text-yellow-900'}`}>
              {holdExpired ? t('ticket.holdExpired') : t('ticket.holdActive')}
            </h2>
            {!holdExpired && holdCountdown && (
              <p className="text-sm text-yellow-800">
                {t('ticket.payWithin')} <span className="font-semibold tabular-nums">{holdCountdown}</span>
              </p>
            )}
            {pollingPayment ? (
              <p className="text-sm text-yellow-800 animate-pulse">{paymentMessage}</p>
            ) : paymentMessage ? (
              <p className="text-sm text-red-700 font-medium">{paymentMessage}</p>
            ) : holdExpired ? (
              <p className="text-sm text-gray-600">
                {t('ticket.holdExpiredHint')}
              </p>
            ) : (
              <p className="text-sm text-yellow-800">
                {t('ticket.payHint')}
              </p>
            )}
            {!holdExpired && (
              <button
                type="button"
                data-testid="payment-button"
                onClick={() => { void handlePay(); }}
                disabled={paying || pollingPayment}
                className="w-full py-3 px-4 rounded-xl bg-brand text-neutral-950 font-semibold hover:bg-brand-hover disabled:opacity-50 transition-colors"
              >
                {paying ? t('ticket.paying') : t('ticket.pay')}
              </button>
            )}
            {holdExpired && (
              <a
                href="/"
                className="inline-block w-full py-3 px-4 rounded-xl bg-gray-800 text-white font-semibold hover:bg-gray-900 transition-colors"
              >
                {t('common.toAfisha')}
              </a>
            )}
          </div>
        )}

        {paymentReview && !groupStillValid && (
          <div
            data-testid="payment-review"
            data-refunded={paymentReview.refunded ? 'true' : 'false'}
            className="bg-amber-50 border border-amber-200 rounded-2xl p-6 text-center space-y-3"
          >
            <div className="text-4xl">{paymentReview.refunded ? '↩️' : '💳'}</div>
            <h2 className="font-semibold text-amber-900">
              {paymentReview.refunded ? t('ticket.reviewRefundedTitle') : t('ticket.reviewTitle')}
            </h2>
            <p className="text-sm text-amber-800">
              {paymentReview.refunded ? t('ticket.reviewRefundedHint') : t('ticket.reviewHint')}
            </p>
          </div>
        )}

        {ticket.status === 'EXPIRED' && !paymentReview && (
          <div className="bg-gray-50 border border-gray-300 rounded-2xl p-6 text-center space-y-3">
            <div className="text-4xl">⌛</div>
            <h2 className="font-semibold text-gray-800">{t('ticket.holdExpired')}</h2>
            <p className="text-sm text-gray-600">
              {t('ticket.holdExpiredHintGroup')}
            </p>
            <a
              href="/"
              className="inline-block w-full py-3 px-4 rounded-xl bg-gray-800 text-white font-semibold hover:bg-gray-900 transition-colors"
            >
              {t('common.toAfisha')}
            </a>
          </div>
        )}

        {ticket.status === 'PENDING' && (
          <div className="bg-amber-50 border border-amber-200 rounded-2xl p-6 text-center">
            <div className="text-4xl mb-2">⏳</div>
            <h2 className="font-semibold text-amber-900">{t('ticket.receiptSent')}</h2>
            <p className="text-sm text-amber-700 mt-1">
              {t('ticket.receiptPending')}
            </p>
          </div>
        )}

        {groupStillValid && (
          <div className="bg-white rounded-2xl shadow-lg p-6 flex flex-col items-center gap-3">
            {ticket.status === 'REFUNDED' ? (
              <p className="text-sm text-purple-800 text-center">{t('ticket.refundedHintGroup')}</p>
            ) : (
              <>
                <div className="text-2xl">✅</div>
                <h2 className="font-semibold text-brand">{t('ticket.confirmed')}</h2>
              </>
            )}
            <div data-testid="ticket-qr" className="p-3 bg-white keep-white rounded-xl">
              <QRCodeSVG value={ticket.groupId ?? ticket.id} size={200} />
            </div>
            <p className="text-xs text-gray-500">{t('ticket.showQr')}</p>
            <a
              data-testid="ticket-pdf"
              href={api.ticketPdfUrl(ticket.groupId ?? ticket.id)}
              download
              className="mt-1 inline-flex items-center gap-2 rounded-xl border border-gray-300 px-4 py-2 text-sm font-semibold text-gray-700 hover:border-brand hover:text-brand transition-colors"
            >
              <svg aria-hidden="true" viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 3v12m0 0-4-4m4 4 4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
              </svg>
              {t('ticket.downloadPdf')}
            </a>
          </div>
        )}

        {ticket.status === 'REJECTED' && (
          <div className="bg-red-50 border border-red-200 rounded-2xl p-6 text-center">
            <div className="text-4xl mb-2">❌</div>
            <h2 className="font-semibold text-red-800">{t('ticket.rejected')}</h2>
            <p className="text-sm text-red-600 mt-1">
              {t('ticket.rejectedHint')}
            </p>
          </div>
        )}

        {ticket.status === 'REFUNDED' && !groupStillValid && (
          <div className="bg-purple-50 border border-purple-200 rounded-2xl p-6 text-center">
            <div className="text-4xl mb-2">↩</div>
            <h2 className="font-semibold text-purple-900">{t('ticket.refunded')}</h2>
            <p className="text-sm text-purple-700 mt-1">
              {t('ticket.refundedHint')}
            </p>
          </div>
        )}

        <SupportContact className="text-center" />

        {members.length > 1 && (
          <div className="bg-white rounded-2xl shadow-lg p-6">
            <h3 className="font-semibold text-gray-800 mb-3">
              {t('ticket.groupTitle', { name: ticket.name, count: members.length - 1 })}
            </h3>
            <div className="space-y-2">
              {members.map(m => (
                <div key={m.id} className="flex justify-between items-center py-1.5 border-b last:border-0">
                  <div className="min-w-0">
                    <div className="text-sm text-gray-800">{m.name}</div>
                    <div className="text-xs text-gray-400">
                      {m.tableNumber != null && m.seatNumber != null
                        ? `${m.zoneName} · ${t('register.placeLine', { table: m.tableNumber, seat: m.seatNumber })}`
                        : m.seatNumber != null
                          ? `${m.zoneName} · ${t('register.seatLine', { number: m.seatNumber })}`
                          : m.zoneName}
                      {m.depositInfo && <span className="block">{m.depositInfo}</span>}
                    </div>
                  </div>
                  <span
                    className={`text-xs px-2 py-0.5 rounded-full shrink-0 ${
                      m.status === 'REFUNDED'
                        ? 'bg-purple-100 text-purple-700'
                        : m.checkedIn
                          ? 'bg-brand/10 text-brand'
                          : 'bg-gray-100 text-gray-500'
                    }`}
                  >
                    {m.status === 'REFUNDED'
                      ? t('ticket.refundedMember')
                      : m.checkedIn
                        ? t('ticket.checkedIn')
                        : t('ticket.waiting')}
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
      </div>
      {leaveDialog}
    </PublicLayout>
  );
}
