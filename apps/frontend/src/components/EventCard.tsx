import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { formatEventDate } from '../i18n/format';
import { effectivePosterSrc } from '../lib/posters';
import type { Venue } from '../types';
import { EventShareActions } from './EventShareActions';
import { TicketMark } from './TicketMark';

const CARD_CLASS = 'group bg-white rounded-2xl shadow-lg overflow-hidden hover:shadow-xl transition-shadow';
const POSTER_CLASS = 'relative aspect-[4/3] bg-gradient-to-br from-brand/25 to-amber-100';
const TITLE_CLASS = 'font-semibold text-gray-800 text-lg';
const DATE_CLASS = 'text-sm text-gray-500 mt-1';

/** How long a tap keeps the hint open: touch screens have no hover to end. */
const HINT_MS = 2500;

function PosterImage({ venue }: { venue: Venue }) {
  const { t } = useTranslation();
  const src = effectivePosterSrc(venue);
  if (!src) {
    return (
      <div className="w-full h-full flex items-center justify-center text-brand/35">
        <TicketMark className="h-16 w-16" />
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={t('afisha.posterAlt', { name: venue.name })}
      className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
    />
  );
}

/** Announced (SOON) event: there is nothing to open yet, so the card only shows a hint. */
function SoonEventCard({ venue }: { venue: Venue }) {
  const { t } = useTranslation();
  const [tapped, setTapped] = useState(false);

  useEffect(() => {
    if (!tapped) return;
    const timer = window.setTimeout(() => setTapped(false), HINT_MS);
    return () => window.clearTimeout(timer);
  }, [tapped]);

  return (
    <article
      data-testid={`event-card-${venue.id}`}
      data-soon="true"
      onClick={e => {
        // The share buttons have their own reaction.
        if (!(e.target as Element).closest('button')) setTapped(true);
      }}
      className={`${CARD_CLASS} cursor-default`}
    >
      <div className={POSTER_CLASS}>
        <div className="absolute inset-0 overflow-hidden">
          <PosterImage venue={venue} />
        </div>
        <div
          className={`keep-white pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-black/65 p-6 text-center text-white transition-opacity duration-200 group-hover:opacity-100 ${
            tapped ? 'opacity-100' : 'opacity-0'
          }`}
        >
          <p className="text-lg font-semibold">{t('register.soonDetails')}</p>
        </div>
        <EventShareActions name={venue.name} slug={venue.slug} />
      </div>
      <div className="p-4">
        <h2 className={TITLE_CLASS}>{venue.name}</h2>
        <p className={DATE_CLASS}>{t('common.soon')}</p>
      </div>
    </article>
  );
}

export function EventCard({ venue }: { venue: Venue }) {
  const { t } = useTranslation();
  if (venue.soon) return <SoonEventCard venue={venue} />;

  const href = `/e/${venue.slug}`;
  return (
    <article data-testid={`event-card-${venue.id}`} className={CARD_CLASS}>
      <div className={POSTER_CLASS}>
        <a href={href} className="absolute inset-0 overflow-hidden" tabIndex={-1} aria-hidden>
          <PosterImage venue={venue} />
        </a>
        <EventShareActions name={venue.name} slug={venue.slug} />
      </div>
      <a href={href} className="block p-4">
        <h2 data-testid="event-open" className={TITLE_CLASS}>{venue.name}</h2>
        <p className={DATE_CLASS}>{venue.date ? formatEventDate(venue.date) : t('common.soon')}</p>
      </a>
    </article>
  );
}
