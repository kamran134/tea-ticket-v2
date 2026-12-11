import { useCallback, useEffect, useState } from 'react';
import { api, ApiError } from '../services/api';
import type { CheckinSession, CheckinStats } from '../types';
import { ThemeToggle } from './ThemeToggle';
import { useAdminAuth } from '../lib/adminAuth';
import { adoptPassFromUrl, clearStoredPass, getStoredPass } from '../lib/scannerPass';
import { AdminLoginGate, NoAccess } from './AdminLoginGate';
import { InboundEmailBadge } from './InboundEmailBadge';
import { ScannerScreen } from './scanner/ScannerScreen';
import { PassLinkForm } from './scanner/PassLinkForm';

const EXPIRY_TIME = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Asia/Baku',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
});

/**
 * /admin — the door scanner. Door staff come in on a link (/admin?pass=…) and see only
 * their event; admins sign in as usual and may check guests in to any event.
 */
export function AdminScanner() {
  const [pass, setPass] = useState<string | null>(() => {
    adoptPassFromUrl();
    return getStoredPass();
  });

  const leavePass = useCallback(() => {
    clearStoredPass();
    setPass(null);
  }, []);

  if (pass) return <PassScanner key={pass} onLeave={leavePass} />;
  return <AdminLoginScanner onPassAdopted={() => setPass(getStoredPass())} />;
}

type PassSessionState =
  | { kind: 'loading' }
  | { kind: 'ready'; session: Extract<CheckinSession, { kind: 'pass' }>; stats: CheckinStats | null }
  | { kind: 'invalid' }
  | { kind: 'failed'; message: string };

function PassScanner({ onLeave }: { onLeave: () => void }) {
  const [state, setState] = useState<PassSessionState>({ kind: 'loading' });

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      const session = await api.checkinSession();
      if (session.kind !== 'pass') {
        setState({ kind: 'invalid' });
        return;
      }
      const stats = await api.checkinStats(session.venue.id).catch(() => null);
      setState({ kind: 'ready', session, stats });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'CHECKIN_PASS_INVALID') {
        setState({ kind: 'invalid' });
      } else {
        setState({ kind: 'failed', message: err instanceof ApiError ? err.message : 'Нет связи с интернетом.' });
      }
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const leave = () => {
    if (window.confirm('Выйти из сканера? Чтобы вернуться, понадобится ссылка от организатора.')) onLeave();
  };

  if (state.kind === 'loading') {
    return <CenteredNote>Открываем сканер…</CenteredNote>;
  }
  if (state.kind === 'failed') {
    return (
      <CenteredNote>
        <p>Не удалось открыть сканер: {state.message}</p>
        <button onClick={() => void load()} className="mt-4 w-full py-3 rounded-xl bg-brand text-neutral-950 font-semibold">
          Повторить
        </button>
      </CenteredNote>
    );
  }
  if (state.kind === 'invalid') {
    return (
      <CenteredNote>
        <p className="text-lg font-semibold text-white">Ссылка больше не действует</p>
        <p className="mt-2 text-sm text-gray-400">
          Она истекла после дня мероприятия или её отозвал организатор. Попросите у организатора новую ссылку.
        </p>
        <button onClick={onLeave} className="mt-6 w-full py-3 rounded-xl bg-gray-700 text-white font-semibold">
          Понятно
        </button>
      </CenteredNote>
    );
  }

  const { session, stats } = state;
  return (
    <ScannerScreen
      lockedVenueId={session.venue.id}
      initialStats={stats}
      onPassInvalid={() => setState({ kind: 'invalid' })}
      header={
        <div className="flex justify-between items-start gap-3">
          <div className="min-w-0">
            <h1 className="text-xl font-bold truncate">{session.venue.name}</h1>
            <p className="text-xs text-gray-400">
              {session.label ? `${session.label} · ` : ''}ссылка до {EXPIRY_TIME.format(new Date(session.expiresAt))}
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <ThemeToggle variant="header" />
            <button onClick={leave} className="text-sm text-gray-400 hover:text-white transition-colors">
              Выйти
            </button>
          </div>
        </div>
      }
    />
  );
}

function AdminLoginScanner({ onPassAdopted }: { onPassAdopted: () => void }) {
  const auth = useAdminAuth();
  const passLinkForm = <PassLinkForm onAdopted={onPassAdopted} />;

  if (!auth.can('tickets.checkin') && auth.state === 'authenticated') {
    return (
      <AdminLoginGate auth={auth} title="Вход для администратора" footer={passLinkForm}>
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
    <AdminLoginGate auth={auth} title="Вход для администратора" footer={passLinkForm}>
      <ScannerScreen
        header={
          <div className="flex justify-between items-center">
            <h1 className="text-xl font-bold">QR Сканер</h1>
            <div className="flex items-center gap-2">
              <InboundEmailBadge authenticated={auth.state === 'authenticated'} variant="dark" />
              {/* Mirrors the Сканер link in ManagePanel — the scanner was a dead end. */}
              <a href="/manage.html" className="text-sm text-gray-400 hover:text-white transition-colors">
                Управление
              </a>
              <ThemeToggle variant="header" />
              <button onClick={() => void auth.logout()} className="text-sm text-gray-400 hover:text-white transition-colors">
                Выйти
              </button>
            </div>
          </div>
        }
      />
    </AdminLoginGate>
  );
}

function CenteredNote({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-gray-900 text-gray-300 flex items-center justify-center p-6">
      <div className="max-w-sm w-full text-center">{children}</div>
    </div>
  );
}
