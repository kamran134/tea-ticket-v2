import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { EVENT_VISIBILITY_MS, eventTiming } from '../lib/eventTiming';
import { api } from '../services/api';
import type { Venue } from '../types';
import { EventCard } from './EventCard';
import { PublicLayout } from './PublicLayout';
import { SupportContact } from './SupportContact';
import { TicketMark } from './TicketMark';

export function Afisha() {
  const { t } = useTranslation();
  const [venues, setVenues] = useState<Venue[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);

  useEffect(() => {
    document.title = t('titles.afisha');
  }, [t]);

  useEffect(() => {
    api.getVenues({ upcoming: true }).then(setVenues).catch(() => setLoadFailed(true));
  }, []);

  useEffect(() => {
    if (!venues?.length) return;
    const next = Math.min(...venues.map(v => v.date ? Date.parse(v.date) + EVENT_VISIBILITY_MS : Infinity));
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => {
      setVenues(venues.filter(v => eventTiming(v) !== 'past'));
    }, Math.min(next - Date.now(), 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [venues]);

  return (
    <PublicLayout>
      <div className="flex-1 p-4">
        <div className="max-w-4xl mx-auto">
          <div className="text-center mb-8 pt-6">
            <h1 className="inline-flex items-center justify-center gap-3 text-xl sm:text-2xl font-bold text-brand">
              <TicketMark className="h-8 w-8 shrink-0" />
              {t('afisha.title')}
            </h1>
            <p className="text-gray-600 mt-2">{t('afisha.subtitle')}</p>
          </div>

          {loadFailed && (
            <div className="text-center text-gray-500 py-16">{t('common.unknownError')}</div>
          )}

          {venues === null && !loadFailed && (
            <div className="text-center text-gray-400 py-16">{t('common.loading')}</div>
          )}

          {venues !== null && venues.length === 0 && (
            <div className="text-center text-gray-400 py-16">
              {t('afisha.empty')}
            </div>
          )}

          {venues !== null && venues.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
              {venues.map(v => <EventCard key={v.id} venue={v} />)}
            </div>
          )}

          <SupportContact className="text-center mt-10" />
        </div>
      </div>
    </PublicLayout>
  );
}
