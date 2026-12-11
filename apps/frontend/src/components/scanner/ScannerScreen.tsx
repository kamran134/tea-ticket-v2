import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { api, ApiError } from '../../services/api';
import type { CheckinStats, PublicTicket } from '../../types';
import { guestState, scanVerdict, type GuestState, type ScanVerdict } from '../../lib/scanVerdict';
import { primeScanFeedback, signalScan, type ScanTone } from '../../lib/scanFeedback';

const GUEST_STATE_STYLE: Record<GuestState, { label: string; className: string }> = {
  passed: { label: 'Прошёл', className: 'bg-brand/20 text-brand' },
  waiting: { label: 'Ждёт входа', className: 'bg-gray-700 text-gray-200' },
  refunded: { label: 'Возврат', className: 'bg-purple-500/20 text-purple-300' },
  unconfirmed: { label: 'Не подтверждён', className: 'bg-amber-500/20 text-amber-300' },
  rejected: { label: 'Отклонён', className: 'bg-red-500/20 text-red-300' },
  expired: { label: 'Бронь истекла', className: 'bg-gray-700 text-gray-400' },
};

const VERDICT_MESSAGE: Record<Exclude<ScanVerdict['kind'], 'admit'>, string> = {
  'all-passed': 'По этому билету все уже прошли',
  refunded: 'По билету оформлен возврат — билет недействителен',
  unconfirmed: 'Билет не подтверждён',
  invalid: 'Билет недействителен',
};

const CHECKIN_ERROR_MESSAGE: Record<string, string> = {
  TICKET_NOT_CONFIRMED: 'Билет не подтверждён — вход невозможен',
  TICKET_ALREADY_CHECKED_IN: 'Этот гость уже прошёл',
  TICKET_NOT_FOUND: 'Билет не найден',
  CHECKIN_WRONG_EVENT: 'Билет на другое мероприятие',
  FORBIDDEN: 'Нет права отмечать вход',
};

const NO_CONNECTION = 'Нет связи с интернетом — проверьте сеть и попробуйте ещё раз';
const WRONG_EVENT = 'Билет на другое мероприятие';

const FLASH_STYLE: Record<ScanTone, string> = {
  success: 'bg-green-600',
  warning: 'bg-amber-500',
  error: 'bg-red-600',
};

/** How long the full-screen result stays up, and when the camera comes back after a success. */
const FLASH_MS: Record<ScanTone, number> = { success: 1300, warning: 2500, error: 2500 };
const RESUME_CAMERA_AFTER_SUCCESS_MS = 1500;

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function guestPlace(guest: PublicTicket): string {
  const parts = [guest.zoneName];
  if (guest.tableNumber != null) parts.push(`стол ${guest.tableNumber}`);
  if (guest.seatNumber != null) parts.push(`место ${guest.seatNumber}`);
  return parts.join(' · ');
}

function isOffline(err: unknown): boolean {
  return !navigator.onLine || (err instanceof TypeError && !(err instanceof ApiError));
}

function checkinErrorMessage(err: unknown): string {
  if (isOffline(err)) return NO_CONNECTION;
  const known = err instanceof ApiError ? CHECKIN_ERROR_MESSAGE[err.code] : undefined;
  if (known) return known;
  const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
  return `Ошибка при регистрации${detail}`;
}

interface Flash {
  tone: ScanTone;
  text: string;
}

/**
 * Camera, ticket lookup and check-in — the same for an admin and for door staff on a link.
 * `lockedVenueId` (a door-staff link) rejects tickets of other events before the request.
 */
export function ScannerScreen({
  header,
  lockedVenueId,
  initialStats,
  onPassInvalid,
}: {
  header: ReactNode;
  lockedVenueId?: string;
  initialStats?: CheckinStats | null;
  /** The door-staff link died mid-shift (expired or revoked). */
  onPassInvalid?: () => void;
}) {
  const [scanning, setScanning] = useState(false);
  const [ticket, setTicket] = useState<PublicTicket | null>(null);
  const [members, setMembers] = useState<PublicTicket[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [stats, setStats] = useState<CheckinStats | null>(initialStats ?? null);
  const [flash, setFlash] = useState<Flash | null>(null);
  const [selectedMemberIds, setSelectedMemberIds] = useState<Set<string>>(new Set());
  const [manualId, setManualId] = useState('');
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastScanRef = useRef('');
  /** The last ticket came from the camera, so after a success the camera reopens by itself. */
  const fromCameraRef = useRef(false);
  const flashTimerRef = useRef<number | undefined>(undefined);
  const resumeTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    setStats(initialStats ?? null);
  }, [initialStats]);

  useEffect(() => {
    return () => {
      scannerRef.current?.stop().catch(() => undefined);
      window.clearTimeout(flashTimerRef.current);
      window.clearTimeout(resumeTimerRef.current);
    };
  }, []);

  const showFlash = (tone: ScanTone, text: string) => {
    signalScan(tone);
    setFlash({ tone, text });
    window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlash(null), FLASH_MS[tone]);
  };

  const handleApiFailure = (err: unknown): boolean => {
    if (err instanceof ApiError && err.code === 'CHECKIN_PASS_INVALID') {
      onPassInvalid?.();
      return true;
    }
    return false;
  };

  const refreshStats = async (venueId: string) => {
    try {
      setStats(await api.checkinStats(venueId));
    } catch (err) {
      handleApiFailure(err);
    }
  };

  const startScanning = () => {
    primeScanFeedback();
    window.clearTimeout(resumeTimerRef.current);
    if (scannerRef.current) return;
    const scanner = new Html5Qrcode('qr-reader');
    scannerRef.current = scanner;
    scanner
      .start({ facingMode: 'environment' }, { fps: 10, qrbox: 250 }, id => void handleScan(id, true), undefined)
      .then(() => setScanning(true))
      .catch(() => {
        scannerRef.current = null;
        showFlash('error', 'Нет доступа к камере');
      });
  };

  const stopScanning = () => {
    const scanner = scannerRef.current;
    if (!scanner) return;
    scannerRef.current = null;
    scanner
      .stop()
      .then(() => setScanning(false))
      .catch(() => setScanning(false));
  };

  const handleScan = async (scannedId: string, fromCamera: boolean) => {
    if (scannedId === lastScanRef.current) return;
    lastScanRef.current = scannedId;
    fromCameraRef.current = fromCamera;

    stopScanning();
    try {
      const { ticket, members } = await api.getTicket(scannedId);
      const groupMembers = members ?? [];
      const scannedRoster = groupMembers.length > 0 ? groupMembers : [ticket];
      setTicket(ticket);
      setMembers(groupMembers);
      setSelectedMemberIds(new Set(
        scannedRoster.filter(m => guestState(m) === 'waiting').map(m => m.id),
      ));
      if (lockedVenueId && ticket.venueId !== lockedVenueId) {
        showFlash('error', WRONG_EVENT);
        return;
      }
      const verdict = scanVerdict(scannedRoster);
      if (verdict.kind === 'all-passed') {
        showFlash('warning', VERDICT_MESSAGE[verdict.kind]);
      } else if (verdict.kind !== 'admit') {
        showFlash('error', VERDICT_MESSAGE[verdict.kind]);
      }
    } catch (err) {
      setTicket(null);
      setMembers([]);
      showFlash('error', isOffline(err) ? NO_CONNECTION : 'Билет не найден');
    } finally {
      lastScanRef.current = '';
    }
  };

  const isGroup = members.length > 0;
  const roster = ticket ? (isGroup ? members : [ticket]) : [];
  const wrongEvent = Boolean(ticket && lockedVenueId && ticket.venueId !== lockedVenueId);
  const verdict = scanVerdict(roster);
  const canAdmit = verdict.kind === 'admit' && !wrongEvent;
  const passedCount = roster.filter(m => guestState(m) === 'passed').length;
  const validCount = roster.filter(m => m.status === 'CONFIRMED').length;
  const refundedCount = roster.filter(m => m.status === 'REFUNDED').length;
  const otherInvalidCount = roster.length - validCount - refundedCount;

  const toggleMember = (id: string) => {
    setSelectedMemberIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const confirmEntry = async () => {
    if (!ticket || !canAdmit) return;
    if (isGroup && selectedMemberIds.size === 0) return;
    primeScanFeedback();
    setConfirming(true);
    try {
      let admittedCount = 1;
      if (isGroup && ticket.groupId) {
        const ids = [...selectedMemberIds];
        const { members: updatedMembers } = await api.checkinGroup(ticket.groupId, ids);
        setMembers(updatedMembers);
        setTicket(updatedMembers.find(m => m.id === ticket.id) ?? ticket);
        admittedCount = ids.length;
        setSelectedMemberIds(new Set());
      } else {
        setTicket(await api.checkin(ticket.id));
      }
      showFlash('success', `Вход разрешён ✓ ${admittedCount} чел.`);
    } catch (err) {
      if (!handleApiFailure(err)) showFlash('error', checkinErrorMessage(err));
      return;
    } finally {
      setConfirming(false);
    }

    void refreshStats(ticket.venueId);
    if (fromCameraRef.current) {
      resumeTimerRef.current = window.setTimeout(() => {
        setTicket(null);
        setMembers([]);
        startScanning();
      }, RESUME_CAMERA_AFTER_SUCCESS_MS);
    }
  };

  return (
    <div data-testid="scanner" className="min-h-screen bg-gray-900 text-white p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
      {flash && (
        <button
          type="button"
          data-testid={flash.tone === 'success' ? 'scanner-success' : 'scanner-error'}
          onClick={() => setFlash(null)}
          className={`fixed inset-0 z-50 flex items-center justify-center p-8 text-center text-3xl font-bold leading-tight text-white ${FLASH_STYLE[flash.tone]}`}
        >
          {flash.text}
        </button>
      )}

      <div className="max-w-md mx-auto space-y-4">
        {header}

        {stats && (
          <div className="flex justify-between rounded-xl bg-gray-800 px-4 py-2.5 text-sm" data-testid="scanner-stats">
            <span className="text-gray-400">
              Куплено: <span className="text-white font-semibold">{stats.purchased}</span>
            </span>
            <span className="text-gray-400">
              Прошло: <span className="text-white font-semibold">{stats.checkedIn}</span>
            </span>
          </div>
        )}

        <div id="qr-reader" className="w-full rounded-xl overflow-hidden bg-gray-800" />

        <button
          onClick={scanning ? stopScanning : startScanning}
          className={`w-full py-4 rounded-xl text-lg font-semibold transition-colors ${
            scanning ? 'bg-red-600 hover:bg-red-700 text-white' : 'bg-brand hover:bg-brand-hover text-neutral-950'
          }`}
        >
          {scanning ? 'Остановить сканер' : 'Сканировать'}
        </button>

        <form
          className="flex gap-2"
          onSubmit={e => {
            e.preventDefault();
            primeScanFeedback();
            if (manualId.trim()) void handleScan(manualId.trim(), false);
          }}
        >
          <input
            data-testid="scanner-input"
            value={manualId}
            onChange={e => setManualId(e.target.value)}
            placeholder="ID билета"
            className="flex-1 rounded-xl bg-gray-800 border border-gray-700 px-3 py-2 text-sm"
          />
          <button
            type="submit"
            data-testid="scanner-submit"
            className="px-4 py-2 rounded-xl bg-gray-700 hover:bg-gray-600 text-sm font-semibold"
          >
            Найти
          </button>
        </form>

        {ticket && (
          <div data-testid="scanner-result" className="bg-gray-800 rounded-2xl p-4 space-y-3">
            <div className="min-w-0">
              <div className="font-semibold truncate">
                {ticket.name}{isGroup ? ` + ${members.length - 1}` : ''}
              </div>
              <div className="text-sm text-gray-400">
                Прошли {passedCount} из {validCount}
                {refundedCount > 0 && <span className="text-purple-300"> · возврат: {refundedCount}</span>}
                {otherInvalidCount > 0 && <span className="text-amber-300"> · недействительны: {otherInvalidCount}</span>}
              </div>
            </div>

            {wrongEvent && (
              <div className="text-center text-red-400 text-sm font-bold py-1">⚠ {WRONG_EVENT}</div>
            )}
            {!wrongEvent && verdict.kind === 'all-passed' && (
              <div data-testid="scanner-all-passed" className="text-center text-red-400 text-sm font-bold py-1">
                ⚠ Все гости по этому билету уже прошли
              </div>
            )}
            {!wrongEvent && verdict.kind === 'refunded' && (
              <div className="text-center text-purple-300 text-sm font-bold py-1">
                ↩ Деньги возвращены, билет недействителен
              </div>
            )}
            {!wrongEvent && (verdict.kind === 'unconfirmed' || verdict.kind === 'invalid') && (
              <div className="text-center text-amber-400 text-sm font-medium py-1">
                {VERDICT_MESSAGE[verdict.kind]}
              </div>
            )}
            {!wrongEvent && verdict.kind !== 'refunded' && refundedCount > 0 && (
              <div className="rounded-lg bg-purple-500/10 border border-purple-500/30 px-3 py-2 text-xs text-purple-200">
                По {refundedCount} {refundedCount === 1 ? 'гостю' : 'гостям'} оформлен возврат — их не пропускать.
              </div>
            )}

            <ul data-testid="scanner-guests" className="space-y-1">
              {roster.map(m => {
                const state = guestState(m);
                const style = GUEST_STATE_STYLE[state];
                const selectable = isGroup && state === 'waiting' && !wrongEvent;
                return (
                  <li key={m.id}>
                    <label
                      className={`flex items-center gap-2 py-1.5 px-2 rounded-lg text-sm ${
                        state === 'waiting' ? 'text-white' : 'text-gray-400'
                      } ${selectable ? 'cursor-pointer hover:bg-gray-700/50' : ''}`}
                    >
                      {isGroup && (
                        <input
                          type="checkbox"
                          checked={state === 'passed' || selectedMemberIds.has(m.id)}
                          disabled={!selectable}
                          onChange={() => toggleMember(m.id)}
                          className="rounded border-gray-500"
                        />
                      )}
                      <span className="flex-1 min-w-0">
                        <span className="block truncate">{m.name}</span>
                        <span className="block text-xs text-gray-500 truncate">{guestPlace(m)}</span>
                      </span>
                      <span
                        data-guest-state={state}
                        className={`shrink-0 text-xs px-2 py-0.5 rounded-full ${style.className}`}
                      >
                        {style.label}
                        {state === 'passed' && m.checkedInAt ? ` ${formatTime(m.checkedInAt)}` : ''}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>

            {canAdmit && (
              <button
                data-testid="checkin-submit"
                onClick={confirmEntry}
                disabled={confirming || (isGroup && selectedMemberIds.size === 0)}
                className="w-full py-4 bg-green-600 text-white hover:bg-green-700 disabled:opacity-50 rounded-xl text-lg font-semibold transition-colors"
              >
                {confirming
                  ? '...'
                  : isGroup
                    ? `Пропустить (${selectedMemberIds.size} чел.)`
                    : 'Пропустить'}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
