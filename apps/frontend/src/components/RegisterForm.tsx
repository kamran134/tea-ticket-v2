import { useState, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../services/api';
import type { Venue } from '../types';
import { formatEventDay } from '../i18n/format';
import { PublicLayout } from './PublicLayout';
import { BackLink } from './BackLink';
import { EventPoster } from './EventPoster';
import { FormattedDescription } from './FormattedDescription';
import { localizedVenueDescription } from '../lib/venueDescription';
import { SupportContact } from './SupportContact';
import { InstagramIcon } from './InstagramIcon';
import { INSTAGRAM } from '../lib/site';
import { trackTargetEventView } from '../lib/metaPixel';
import { CheckoutSupport } from './CheckoutSupport';
import { LinkCheckout } from './LinkCheckout';

interface Props {
  slug: string;
}

function isPastEvent(venue: Venue): boolean {
  return venue.date !== null && new Date(venue.date).getTime() < Date.now();
}

/**
 * Event page. Online acquiring is off: tickets are sold through static payment links
 * (see LinkCheckout), so there is no seat map or cart here.
 */
export function RegisterForm({ slug }: Props) {
  const { t, i18n } = useTranslation();
  const [venue, setVenue] = useState<Venue | null>(null);
  const [venueNotFound, setVenueNotFound] = useState(false);

  // Matches the server-rendered <title> (backend services/seo) once the event is known.
  useEffect(() => {
    document.title = venue
      ? t(isPastEvent(venue) ? 'titles.eventPast' : 'titles.event', {
          name: venue.name,
          day: venue.date ? formatEventDay(venue.date) : t('common.soon'),
        })
      : t('titles.register');
  }, [t, venue]);

  useEffect(() => {
    api.getVenueBySlug(slug)
      .then(setVenue)
      .catch(() => setVenueNotFound(true));
  }, [slug]);

  useEffect(() => {
    if (venue && !isPastEvent(venue)) trackTargetEventView(venue.slug);
  }, [venue]);

  if (venueNotFound) {
    return (
      <PublicLayout>
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="text-center">
            <div className="text-4xl mb-2">🔍</div>
            <h1 className="text-xl font-semibold text-gray-700">{t('register.notFoundTitle')}</h1>
            <p className="text-gray-500 mt-1">{t('register.notFoundHint')}</p>
            <SupportContact className="mt-4" />
            <a href="/" className="inline-block mt-4 text-brand hover:underline">{t('common.toAfisha')}</a>
          </div>
        </div>
      </PublicLayout>
    );
  }

  if (!venue) {
    return (
      <PublicLayout>
        <div className="flex-1 flex flex-col items-center justify-center gap-3 p-4 text-center text-gray-400">
          <p>{t('common.loading')}</p>
          <SupportContact />
        </div>
      </PublicLayout>
    );
  }

  const place = [venue.venueName, venue.venueAddress, t('common.city')].filter(Boolean).join(', ');
  const unitPrice = venue.linkTicketPrice ? Number(venue.linkTicketPrice) : null;

  const poster = (
    <div className="mb-6 space-y-4">
      <EventPoster
        name={venue.name}
        slug={venue.slug}
        date={venue.date}
        place={place}
        posterImage={venue.posterImage}
        ageRating={venue.ageRating}
        currency={venue.currency}
        minPrice={isPastEvent(venue) ? null : unitPrice}
        hasPriceRange={false}
        ticketPriceLabel
      />
      <div className="flex items-center gap-2 text-sm">
        <a
          href={INSTAGRAM}
          target="_blank"
          rel="noreferrer"
          aria-label="Instagram"
          className="text-gray-500 hover:text-brand transition-colors"
        >
          <InstagramIcon className="size-5" />
        </a>
        <a
          href={INSTAGRAM}
          target="_blank"
          rel="noreferrer"
          className="font-medium text-gray-700 hover:text-brand transition-colors"
        >
          @bir_manat_band
        </a>
      </div>
      <FormattedDescription html={localizedVenueDescription(venue, i18n.language)} className="text-sm text-gray-600 text-left" />
    </div>
  );

  // Sales stop at the start time.
  if (isPastEvent(venue)) {
    return (
      <PublicLayout>
        <div className="flex-1 flex items-start justify-center p-4">
          <div className="w-full max-w-md">
            <BackLink href="/" label={t('common.toAfisha')} className="mb-4" />
            {poster}
            <div className="bg-white rounded-2xl shadow-lg p-6 text-center">
              <h2 className="text-lg font-semibold text-gray-800">{t('register.pastTitle')}</h2>
              <p className="text-gray-500 mt-1">{t('register.pastHint')}</p>
              <a href="/" className="inline-block mt-4 text-brand hover:underline">{t('common.toAfisha')}</a>
            </div>
          </div>
        </div>
      </PublicLayout>
    );
  }

  return (
    <PublicLayout>
      <div className="flex-1 flex items-start justify-center p-4">
        <div className="w-full max-w-md">
          <BackLink href="/" label={t('common.toAfisha')} className="mb-4" />
          {poster}

          <div className="bg-white rounded-2xl shadow-lg p-6">
            <LinkCheckout venue={venue} />
            <CheckoutSupport className="mt-6" />
          </div>
        </div>
      </div>
    </PublicLayout>
  );
}
