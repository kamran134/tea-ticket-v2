import { useTranslation } from 'react-i18next';
import { formatEventDateTime } from '../i18n/format';
import { formatPrice, type Currency } from '../types';
import { EventShareActions } from './EventShareActions';

interface Props {
  name: string;
  slug: string;
  /** Null for an announced (SOON) event without a date yet. */
  date: string | null;
  /** "Hall, address, city" — whatever is known. */
  place?: string;
  posterImage: string | null;
  ageRating: string | null;
  currency: Currency | string;
  /** Min zone price; omit or null when there are no sellable zones yet. */
  minPrice: number | null;
  /** True when zone prices differ (show "from min"). */
  hasPriceRange: boolean;
  /** Event page: show the single ticket price as "Цена билета: N". */
  ticketPriceLabel?: boolean;
}

/**
 * Hero poster for the public event page. Overlay text stays light on a dark
 * gradient so it remains readable in both light and dark themes.
 */
export function EventPoster({
  name,
  slug,
  date,
  place,
  posterImage,
  ageRating,
  currency,
  minPrice,
  hasPriceRange,
  ticketPriceLabel = false,
}: Props) {
  const { t } = useTranslation();

  const priceLabel =
    minPrice == null
      ? null
      : ticketPriceLabel
        ? t('register.ticketPrice', { price: formatPrice(minPrice, currency) })
        : hasPriceRange
          ? t('register.priceFrom', { price: formatPrice(minPrice, currency) })
          : formatPrice(minPrice, currency);

  return (
    <div className="relative aspect-auto min-h-[300px] sm:min-h-0 sm:aspect-[16/9] rounded-2xl overflow-hidden shadow-lg bg-gradient-to-br from-brand/25 to-amber-100">
      {posterImage ? (
        <img
          src={posterImage}
          alt={t('afisha.posterAlt', { name })}
          className="absolute inset-0 w-full h-full object-cover"
        />
      ) : null}

      {/* keep-white: dark-theme CSS remaps gray/brand text; overlay stays light */}
      <div className="keep-white absolute inset-0 bg-gradient-to-t from-black/75 via-black/35 to-black/10" />

      <div className="keep-white absolute inset-0 flex flex-col justify-end p-4 sm:p-5 text-white">
        <div className="flex items-end justify-between gap-3">
          <h1 className="text-2xl sm:text-3xl font-bold leading-tight text-brand drop-shadow-sm">
            {name}
          </h1>
          {ageRating && (
            <span className="shrink-0 rounded-md bg-white/20 px-2 py-0.5 text-sm font-semibold backdrop-blur-sm">
              {ageRating}
            </span>
          )}
        </div>
        <p className="mt-1.5 text-sm sm:text-base text-white/90">
          {date ? formatEventDateTime(date) : t('common.soon')}
        </p>
        {place && (
          <p className="mt-0.5 text-sm text-white/85">{place}</p>
        )}
        {priceLabel && (
          <p className="mt-1 text-sm sm:text-base font-semibold text-white/95">
            {priceLabel}
          </p>
        )}
      </div>
      <EventShareActions name={name} slug={slug} />
    </div>
  );
}
