import { useState, useEffect, useRef } from 'react';
import { Html5Qrcode } from 'html5-qrcode';
import { api, ApiError } from '../services/api';
import type { PublicTicket } from '../types';
import { guestState, scanVerdict, type GuestState, type ScanVerdict } from '../lib/scanVerdict';
import { ThemeToggle } from './ThemeToggle';
import { useAdminAuth } from '../lib/adminAuth';
import { AdminLoginGate, NoAccess } from './AdminLoginGate';
import { InboundEmailBadge } from './InboundEmailBadge';

const GUEST_STATE_STYLE: Record<GuestState, { label: string; className: string }> = {
  passed: { label: 'Прошёл', className: 'bg-brand/20 text-brand' },
  waiting: { label: 'Ждёт входа', className: 'bg-gray-700 text-gray-200' },
  refunded: { label: 'Возврат', className: 'bg-purple-500/20 text-purple-300' },
  unconfirmed: { label: 'Не подтверждён', className: 'bg-amber-500/20 text-amber-300' },
  rejected: { label: 'Отклонён', className: 'bg-red-500/20 text-red-300' },
  expired: { label: 'Бронь истекла', className: 'bg-gray-700 text-gray-400' },
};

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
}

function guestPlace(guest: PublicTicket): string {
  const parts = [guest.zoneName];
  if (guest.tableNumber != null) parts.push(`стол ${guest.tableNumber}`);
  if (guest.seatNumber != null) parts.push(`место ${guest.seatNumber}`);
  return parts.join(' · ');
}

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
  FORBIDDEN: 'Нет права отмечать вход',
};

function checkinErrorMessage(err: unknown): string {
  const known = err instanceof ApiError ? CHECKIN_ERROR_MESSAGE[err.code] : undefined;
  if (known) return known;
  const detail = err instanceof Error && err.message ? `: ${err.message}` : '';
  return `Ошибка при регистрации${detail}`;
}

export function AdminScanner() {
  const auth = useAdminAuth();
  const [scanning, setScanning] = useState(false);
  const [ticket, setTicket] = useState<PublicTicket | null>(null);
  const [members, setMembers] = useState<PublicTicket[]>([]);
  const [confirming, setConfirming] = useState(false);
  const [stats, setStats] = useState<{ purchased: number; checkedIn: number } | null>(null);
  const [message, setMessage] = useState('');
  const [messageType, setMessageType] = useState<'success' | 'error'>('success');
  const [selectedMemberIds, setSelectedMemberIds] = useState<Set<string>>(new Set());
  const [manualId, setManualId] = useState('');
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const lastScanRef = useRef('');

  useEffect(() => {
    return () => {
      scannerRef.current?.stop().catch(() => undefined);
    };
  }, []);

  const showMessage = (text: string, type: 'success' | 'error') => {
    setMessage(text);
    setMessageType(type);
    setTimeout(() => setMessage(''), 3000);
  };

  const logout = () => {
    stopScanning();
    void auth.logout();
  };

  const startScanning = () => {
    const scanner = new Html5Qrcode('qr-reader');
    scannerRef.current = scanner;
    scanner
      .start({ facingMode: 'environment' }, { fps: 10, qrbox: 250 }, handleScan, undefined)
      .then(() => setScanning(true))
      .catch(() => showMessage('Нет доступа к камере', 'error'));
  };

  const stopScanning = () => {
    if (!scannerRef.current) return;
    scannerRef.current
      .stop()
      .then(() => {
        setScanning(false);
        scannerRef.current = null;
      })
      .catch(() => undefined);
  };

  const handleScan = async (scannedId: string) => {
    if (scannedId === lastScanRef.current) return;
    lastScanRef.current = scannedId;

    setStats(null);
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
      const verdict = scanVerdict(scannedRoster);
      if (verdict.kind !== 'admit') {
        showMessage(VERDICT_MESSAGE[verdict.kind], 'error');
      }
    } catch {
      setTicket(null);
      setMembers([]);
      showMessage('Билет не найден', 'error');
    } finally {
      lastScanRef.current = '';
    }
  };

  const isGroup = members.length > 0;
  const roster = ticket ? (isGroup ? members : [ticket]) : [];
  const verdict = scanVerdict(roster);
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
    if (!ticket) return;
    if (verdict.kind !== 'admit') return;
    if (isGroup && selectedMemberIds.size === 0) return;
    setConfirming(true);
    try {
      let updated = ticket;
      let admittedCount = 1;
      if (isGroup && ticket.groupId) {
        const ids = [...selectedMemberIds];
        const { members: updatedMembers } = await api.checkinGroup(ticket.groupId, ids);
        setMembers(updatedMembers);
        updated = updatedMembers.find(m => m.id === ticket.id) ?? ticket;
        admittedCount = ids.length;
        setSelectedMemberIds(new Set());
      } else {
        updated = await api.checkin(ticket.id);
      }
      setTicket(updated);
      showMessage(`Вход разрешён ✓ (${admittedCount} чел.)`, 'success');
    } catch (err) {
      showMessage(checkinErrorMessage(err), 'error');
      return;
    } finally {
      setConfirming(false);
    }

    // The venue counter is a bonus: it needs tickets.view on this event, and failing to
    // load it must never look like a failed check-in.
    if (!auth.can('tickets.view')) return;
    try {
      const venueTickets = await api.getTickets(ticket.venueId, 'CONFIRMED');
      setStats({
        purchased: venueTickets.length,
        checkedIn: venueTickets.filter(t => t.checkedIn).length,
      });
    } catch {
      setStats(null);
    }
  };

  if (!auth.can('tickets.checkin') && auth.state === 'authenticated') {
    return (
      <AdminLoginGate auth={auth} title="Вход для администратора">
        <div className="app-bg flex items-center justify-center p-4">
          <div className="max-w-sm w-full space-y-4">
            <NoAccess message="У вашей роли нет права отмечать приход гостей." />
            <button
              onClick={() => void auth.logout()}
              className="w-full text-sm text-gray-500 hover:text-gray-800"
            >
              Выйти
            </button>
          </div>
        </div>
      </AdminLoginGate>
    );
  }

  return (
    <AdminLoginGate auth={auth} title="Вход для администратора">
    <div data-testid="scanner" className="min-h-screen bg-gray-900 text-white p-4">
      <div className="max-w-md mx-auto space-y-4">
        <div className="flex justify-between items-center">
          <h1 className="text-xl font-bold">QR Сканер</h1>
          <div className="flex items-center gap-2">
            <InboundEmailBadge
              authenticated={auth.state === 'authenticated'}
              variant="dark"
            />
            {/* Mirrors the Сканер link in ManagePanel — the scanner was a dead end. */}
            <a href="/manage.html" className="text-sm text-gray-400 hover:text-white transition-colors">
              Управление
            </a>
            <ThemeToggle variant="header" />
            <button onClick={logout} className="text-sm text-gray-400 hover:text-white transition-colors">
              Выйти
            </button>
          </div>
        </div>

        {message && (
          <div
            data-testid={messageType === 'success' ? 'scanner-success' : 'scanner-error'}
            className={`p-3 rounded-xl text-center font-semibold transition-all ${
              messageType === 'success' ? 'bg-brand text-neutral-950' : 'bg-red-600 text-white'
            }`}
          >
            {message}
          </div>
        )}

        {/* Camera viewport */}
        <div id="qr-reader" className="w-full rounded-xl overflow-hidden bg-gray-800" />

        <button
          onClick={scanning ? stopScanning : startScanning}
          className={`w-full py-3 rounded-xl font-semibold transition-colors ${
            scanning ? 'bg-red-600 hover:bg-red-700 text-white' : 'bg-brand hover:bg-brand-hover text-neutral-950'
          }`}
        >
          {scanning ? 'Остановить сканер' : 'Сканировать'}
        </button>

        <div className="flex gap-2">
          <input
            data-testid="scanner-input"
            value={manualId}
            onChange={e => setManualId(e.target.value)}
            placeholder="ID билета"
            className="flex-1 rounded-xl bg-gray-800 border border-gray-700 px-3 py-2 text-sm"
          />
          <button
            type="button"
            data-testid="scanner-submit"
            onClick={() => { if (manualId.trim()) void handleScan(manualId.trim()); }}
            className="px-4 py-2 rounded-xl bg-gray-700 hover:bg-gray-600 text-sm font-semibold"
          >
            Найти
          </button>
        </div>

        {ticket && (
          <div data-testid="scanner-result" className="bg-gray-800 rounded-2xl p-4 space-y-3">
            <div className="flex justify-between items-start gap-3">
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
            </div>

            {verdict.kind === 'all-passed' && (
              <div data-testid="scanner-all-passed" className="text-center text-red-400 text-sm font-bold py-1">
                ⚠ Все гости по этому билету уже прошли
              </div>
            )}
            {verdict.kind === 'refunded' && (
              <div className="text-center text-purple-300 text-sm font-bold py-1">
                ↩ Деньги возвращены, билет недействителен
              </div>
            )}
            {(verdict.kind === 'unconfirmed' || verdict.kind === 'invalid') && (
              <div className="text-center text-amber-400 text-sm font-medium py-1">
                {VERDICT_MESSAGE[verdict.kind]}
              </div>
            )}
            {verdict.kind !== 'refunded' && refundedCount > 0 && (
              <div className="rounded-lg bg-purple-500/10 border border-purple-500/30 px-3 py-2 text-xs text-purple-200">
                По {refundedCount} {refundedCount === 1 ? 'гостю' : 'гостям'} оформлен возврат — их не пропускать.
              </div>
            )}

            <ul data-testid="scanner-guests" className="space-y-1">
              {roster.map(m => {
                const state = guestState(m);
                const style = GUEST_STATE_STYLE[state];
                const selectable = isGroup && state === 'waiting';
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

            {verdict.kind === 'admit' && (
              <button
                data-testid="checkin-submit"
                onClick={confirmEntry}
                disabled={confirming || (isGroup && selectedMemberIds.size === 0)}
                className="w-full py-2.5 bg-brand text-neutral-950 hover:bg-brand-hover disabled:opacity-50 rounded-xl font-semibold transition-colors"
              >
                {confirming
                  ? '...'
                  : isGroup
                    ? `Подтвердить вход (${selectedMemberIds.size} чел.)`
                    : 'Подтвердить вход'}
              </button>
            )}

            {stats && (
              <div className="border-t border-gray-700 pt-3 flex justify-between text-sm">
                <span className="text-gray-400">
                  Куплено: <span className="text-white font-semibold">{stats.purchased}</span>
                </span>
                <span className="text-gray-400">
                  Прошло: <span className="text-white font-semibold">{stats.checkedIn}</span>
                </span>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
    </AdminLoginGate>
  );
}
