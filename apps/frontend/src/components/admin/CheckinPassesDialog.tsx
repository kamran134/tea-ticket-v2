import { useCallback, useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { api } from '../../services/api';
import { toast } from '../../services/toast';
import { buildPassLink } from '../../lib/scannerPass';
import type { CheckinPass } from '../../types';

const INPUT_CLASS =
  'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand';

const DATE_TIME = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Asia/Baku',
  day: 'numeric',
  month: 'long',
  hour: '2-digit',
  minute: '2-digit',
});

function formatDateTime(iso: string): string {
  return DATE_TIME.format(new Date(iso));
}

type PassState = 'active' | 'expired' | 'revoked';

function passState(pass: CheckinPass, now: number): PassState {
  if (pass.revokedAt) return 'revoked';
  return new Date(pass.expiresAt).getTime() <= now ? 'expired' : 'active';
}

const STATE_LABEL: Record<PassState, { text: string; className: string }> = {
  active: { text: 'Действует', className: 'bg-green-100 text-green-700' },
  expired: { text: 'Истекла', className: 'bg-gray-100 text-gray-500' },
  revoked: { text: 'Отозвана', className: 'bg-red-100 text-red-600' },
};

/** A link just created: its secret is known only now, so it is shown in full once. */
interface IssuedLink {
  passId: string;
  label: string | null;
  url: string;
}

/**
 * Door-staff links of one event. Whoever opens a link can check guests in to this event
 * only, until two hours after the start or until the link is revoked here.
 */
export function CheckinPassesDialog({
  venue,
  onClose,
}: {
  venue: { id: string; name: string };
  onClose: () => void;
}) {
  const [passes, setPasses] = useState<CheckinPass[] | null>(null);
  const [label, setLabel] = useState('');
  const [creating, setCreating] = useState(false);
  const [issued, setIssued] = useState<IssuedLink | null>(null);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setPasses(await api.getCheckinPasses(venue.id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Не удалось загрузить ссылки');
      setPasses([]);
    }
  }, [venue.id]);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreating(true);
    try {
      const { pass, secret } = await api.createCheckinPass(venue.id, label);
      setIssued({ passId: pass.id, label: pass.label, url: buildPassLink(secret) });
      setPasses(prev => [pass, ...(prev ?? [])]);
      setLabel('');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Не удалось создать ссылку');
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (pass: CheckinPass) => {
    if (!window.confirm(`Отозвать ссылку${pass.label ? ` «${pass.label}»` : ''}? Сканер по ней сразу перестанет работать.`)) {
      return;
    }
    setRevokingId(pass.id);
    try {
      const updated = await api.revokeCheckinPass(venue.id, pass.id);
      setPasses(prev => (prev ?? []).map(p => (p.id === updated.id ? updated : p)));
      if (issued?.passId === pass.id) setIssued(null);
      toast.success('Ссылка отозвана');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Не удалось отозвать ссылку');
    } finally {
      setRevokingId(null);
    }
  };

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Ссылка скопирована');
    } catch {
      toast.error('Не удалось скопировать — выделите ссылку вручную');
    }
  };

  const share = async (link: IssuedLink) => {
    try {
      await navigator.share({
        title: `Сканер: ${venue.name}`,
        text: `Ссылка для входа контролёра на «${venue.name}». Действует до истечения двух часов с начала мероприятия.`,
        url: link.url,
      });
    } catch {
      // Cancelled by the user, or the share sheet is unavailable — copying still works.
    }
  };

  const now = Date.now();
  const canShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
      <div
        className="relative bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[calc(100dvh-2rem)] flex flex-col p-6 gap-4"
        data-testid="checkin-passes-dialog"
      >
        <div>
          <h3 className="text-lg font-semibold text-gray-800">Ссылки для контролёров</h3>
          <p className="text-sm text-gray-500 mt-1">
            «{venue.name}». По ссылке открывается сканер без входа в админку — только отметка гостей этого
            мероприятия. Ссылка сгорает через два часа после начала.
          </p>
        </div>

        <form onSubmit={create} className="flex gap-2">
          <input
            className={INPUT_CLASS}
            placeholder="Кому (необязательно), напр. «Анар, вход 1»"
            maxLength={60}
            value={label}
            onChange={e => setLabel(e.target.value)}
          />
          <button
            type="submit"
            disabled={creating}
            className="shrink-0 px-4 py-2 bg-brand text-neutral-950 rounded-lg text-sm font-semibold hover:bg-brand-hover disabled:opacity-50"
          >
            {creating ? '...' : 'Создать'}
          </button>
        </form>

        {issued && (
          <div className="rounded-xl border border-brand/40 bg-brand/5 p-4 space-y-3" data-testid="checkin-pass-issued">
            <p className="text-sm font-medium text-gray-800">
              Ссылка{issued.label ? ` для «${issued.label}»` : ''} готова. Отправьте её контролёру — повторно
              её показать нельзя, но можно создать новую.
            </p>
            <div className="flex justify-center bg-white rounded-lg p-3">
              <QRCodeSVG value={issued.url} size={168} />
            </div>
            <input
              readOnly
              value={issued.url}
              onFocus={e => e.currentTarget.select()}
              className="w-full border border-gray-200 rounded-lg px-2.5 py-1.5 text-xs font-mono text-gray-600 bg-white"
            />
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void copy(issued.url)}
                className="flex-1 py-2 rounded-lg bg-gray-800 text-white text-sm font-semibold hover:bg-gray-700"
              >
                Скопировать
              </button>
              {canShare && (
                <button
                  type="button"
                  onClick={() => void share(issued)}
                  className="flex-1 py-2 rounded-lg border border-gray-300 text-sm font-semibold text-gray-700 hover:bg-gray-50"
                >
                  Отправить…
                </button>
              )}
            </div>
          </div>
        )}

        <div className="min-h-0 overflow-y-auto overscroll-contain -mr-2 pr-2 space-y-2">
          {passes === null && <p className="text-sm text-gray-400">Загрузка…</p>}
          {passes?.length === 0 && <p className="text-sm text-gray-400">Ссылок пока нет.</p>}
          {passes?.map(pass => {
            const state = passState(pass, now);
            const style = STATE_LABEL[state];
            return (
              <div key={pass.id} className="flex items-center gap-3 rounded-lg border border-gray-100 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-sm text-gray-800 truncate">{pass.label || 'Без имени'}</div>
                  <div className="text-xs text-gray-400">
                    {state === 'active' ? `до ${formatDateTime(pass.expiresAt)}` : `выдана ${formatDateTime(pass.createdAt)}`}
                    {pass.lastUsedAt ? ` · в сканере ${formatDateTime(pass.lastUsedAt)}` : ' · ещё не открывали'}
                  </div>
                </div>
                <span className={`shrink-0 text-xs px-2 py-0.5 rounded-full ${style.className}`}>{style.text}</span>
                {state === 'active' && (
                  <button
                    type="button"
                    onClick={() => void revoke(pass)}
                    disabled={revokingId === pass.id}
                    className="shrink-0 text-xs text-red-500 hover:underline disabled:opacity-50"
                  >
                    Отозвать
                  </button>
                )}
              </div>
            );
          })}
        </div>

        <button
          type="button"
          onClick={onClose}
          className="w-full py-2 rounded-lg border border-gray-300 text-sm font-semibold text-gray-700 hover:bg-gray-50"
        >
          Закрыть
        </button>
      </div>
    </div>
  );
}
