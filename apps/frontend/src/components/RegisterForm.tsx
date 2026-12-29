import { eventTiming, EVENT_VISIBILITY_MS } from '../lib/eventTiming';
import { isZoneCell } from './grid/gridGeometry';
import { DepositDialog, depositTerms, useDepositDescription } from './Deposits';
import { effectivePosterSrc } from '../lib/posters';
import { useState, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { BuyerFields, validBuyer } from './BuyerFields';
import { Fragment } from 'react';
import { translateApiError } from '../i18n/apiErrors';
import { formatEventDay } from '../i18n/format';
import { api } from '../services/api';
import type { PromoQuote, Venue, Zone, Seat, ZoneTable } from '../types';
import { formatPrice } from '../types';
import {
  basketRows,
  cartCount as countCart,
  cartSeatIds as idsFromCart,
  cartTotal as sumCart,
  pruneOccupiedSeats,
  toCheckoutItems,
  toggleSeatInCart,
  type CartLine,
} from '../lib/cart';
import { trackAddToCart, trackInitiateCheckout, trackViewContent } from '../lib/analytics';
import { SeatPicker } from './SeatPicker';
import { chairGroup } from '../lib/seatGroups';
import { TablePicker } from './TablePicker';
import { VenueGridMap } from './VenueGridMap';
import { PromoCodeField } from './PromoCodeField';
import { QuantityModal } from './QuantityModal';
import { BackLink } from './BackLink';
import { TableSeatPicker } from './TableSeatPicker';
import { PublicLayout } from './PublicLayout';
import { FormattedDescription } from './FormattedDescription';
import { localizedVenueDescription } from '../lib/venueDescription';
import { EventPoster } from './EventPoster';
import { SupportContact } from './SupportContact';
import { AdmissionCounter } from './AdmissionCounter';



interface Props {
  slug: string;
  gift?: { id: string; quantity: number; name: string; phone: string; email: string };
  onBooked?: (ticketId: string) => void;
}


function isPastEvent(venue: Venue): boolean {
  return eventTiming(venue) === 'past';
}

export function RegisterForm({ slug, gift, onBooked }: Props) {
  const Layout = gift ? Fragment : PublicLayout;
  const depositDescription = useDepositDescription();
  const { t, i18n } = useTranslation();
  const [venue, setVenue] = useState<Venue | null>(null);
  useEffect(() => {
    if (!venue?.date || isPastEvent(venue)) return;
    const end = Date.parse(venue.date) + EVENT_VISIBILITY_MS;
    if (!Number.isFinite(end)) return;
    let timer: number;
    const check = () => {
      const remaining = end - Date.now();
      if (remaining <= 0) setVenue({ ...venue, active: false });
      else timer = window.setTimeout(check, Math.min(remaining, 2_147_483_647));
    };
    check();
    return () => window.clearTimeout(timer);
  }, [venue]);
  const [venueNotFound, setVenueNotFound] = useState(false);
  const [zones, setZones] = useState<Zone[]>([]);
  const [zonesLoaded, setZonesLoaded] = useState(false);
  const [name, setName] = useState(gift?.name ?? '');
  const [phone, setPhone] = useState<string | undefined>(gift?.phone.startsWith('+') ? gift.phone : gift?.phone ? '+' + gift.phone.replace(/\D/g, '') : undefined);
  const [email, setEmail] = useState(gift?.email ?? '');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const [cart, setCart] = useState<CartLine[]>([]);
  const [namedGuests, setNamedGuests] = useState(false);
  const [consent, setConsent] = useState(false);
  const [consentMissing, setConsentMissing] = useState(false);
  const [guestNameInputs, setGuestNameInputs] = useState<string[]>([]);

  const [tablesByZone, setTablesByZone] = useState<Record<string, ZoneTable[]>>({});

  const [legacySeatZoneId, setLegacySeatZoneId] = useState<string | null>(null);
  const [legacySeatsCache, setLegacySeatsCache] = useState<Record<string, Seat[]>>({});
  const [legacySeatsLoading, setLegacySeatsLoading] = useState(false);

  const [quantityModalZoneId, setQuantityModalZoneId] = useState<string | null>(null);
  const [quantityModalTable, setQuantityModalTable] = useState<{ zone: Zone; table: ZoneTable } | null>(null);
  const [gridMapOpen, setGridMapOpen] = useState(false);
  const [gridCartSnapshot, setGridCartSnapshot] = useState<CartLine[] | null>(null);
  const [promoInput, setPromoInput] = useState('');
  const [appliedCode, setAppliedCode] = useState<string | null>(null);
  const [quote, setQuote] = useState<PromoQuote | null>(null);
  const [promoError, setPromoError] = useState('');
  const [promoLoading, setPromoLoading] = useState(false);
  const [quoteNonce, setQuoteNonce] = useState(0);

  // Matches the server-rendered <title> (backend services/seo) once the event is known.
  useEffect(() => {
    if (gift) return;
    document.title = venue
      ? t(isPastEvent(venue) ? 'titles.eventPast' : 'titles.event', {
          name: venue.name,
          day: venue.date ? formatEventDay(venue.date) : t('common.soon'),
        })
      : t('titles.register');
  }, [t, venue, gift]);

  useEffect(() => {
    api.getVenueBySlug(slug)
      .then(setVenue)
      .catch(() => setVenueNotFound(true));
  }, [slug]);

  useEffect(() => {
    if (!gift && venue && !isPastEvent(venue)) trackViewContent(venue.slug);
  }, [venue, gift]);

  useEffect(() => {
    if (!venue) return;
    api.getZones(venue.id).then(list => {
      setZones(list);
      setZonesLoaded(true);
    });
  }, [venue]);

  const currency = venue?.currency ?? '₼';
  const zoneById = new Map(zones.map(z => [z.id, z]));
  // General admission: no seat map, only a ticket counter for the admission zone.
  // GET /zones already returns just that zone in this mode.
  const generalAdmission = venue?.generalAdmission === true;
  const admissionZone = generalAdmission && venue ? zoneById.get(venue.admissionZoneId ?? '') : undefined;

  const gridZoneIds = new Set<string>();
  if (venue?.gridLayout && !generalAdmission) {
    for (const row of venue.gridLayout.cells) {
      for (const cell of row) if (isZoneCell(cell)) gridZoneIds.add(cell);
    }
  }
  const hasGridZones = gridZoneIds.size > 0;
  // A SEATED/TABLE zone with zero ever-created seats/tables is an unfinished
  // admin draft (created but never drawn on the grid) — not a sellable legacy
  // zone. GENERAL zones are excluded from this check: their capacity is a
  // standalone field set by the admin and is valid without any drawing.
  const isPhantomZone = (z: Zone) => (z.type === 'SEATED' || z.type === 'TABLE') && (z.totalCapacity ?? 0) === 0;
  const listedZones = generalAdmission ? [] : zones;
  const tableZones = listedZones.filter(z => z.type === 'TABLE' && !gridZoneIds.has(z.id) && !isPhantomZone(z));
  const cardZones = listedZones.filter(z => z.type !== 'TABLE' && !gridZoneIds.has(z.id) && !isPhantomZone(z));

  const legacyTableZoneKey = tableZones.map(z => z.id).join(',');
  useEffect(() => {
    const tableZoneIds = legacyTableZoneKey ? legacyTableZoneKey.split(',') : [];
    if (tableZoneIds.length === 0) { setTablesByZone({}); return; }
    let cancelled = false;
    Promise.all(tableZoneIds.map(id => api.getTables(id).then(tables => [id, tables] as const)))
      .then(entries => { if (!cancelled) setTablesByZone(Object.fromEntries(entries)); });
    return () => { cancelled = true; };
  }, [legacyTableZoneKey]);

  const cartSeatIds = idsFromCart(cart);
  const cartQuantityByZone: Record<string, number> = {};
  const cartQuantityByTable: Record<string, number> = {};
  for (const line of cart) {
    if (line.tableId) cartQuantityByTable[line.tableId] = (cartQuantityByTable[line.tableId] ?? 0) + line.quantity;
    else if (!line.seatId) cartQuantityByZone[line.zoneId] = (cartQuantityByZone[line.zoneId] ?? 0) + line.quantity;
  }
  const cartCount = countCart(cart);
  const cartTotal = sumCart(cart);

  // The general-admission counter starts at one ticket, so that is not yet an AddToCart:
  // it is reported on the first change of the counter or at checkout.
  useEffect(() => {
    if (!gift && venue && cartCount > 0 && !venue.generalAdmission) trackAddToCart(venue.slug);
  }, [venue, cartCount, gift]);

  const checkoutItems = useMemo(() => toCheckoutItems(cart), [cart]);
  const payable = gift ? 0 : quote?.total ?? cartTotal;

  const applyPromo = () => {
    const code = promoInput.trim();
    if (!code) return;
    setAppliedCode(code);
    setQuoteNonce(n => n + 1);
  };

  const clearPromo = () => {
    setAppliedCode(null);
    setQuote(null);
    setPromoInput('');
    setPromoError('');
  };

  useEffect(() => {
    if (!appliedCode) return;
    if (!venue || cart.length === 0) {
      setQuote(null);
      setPromoLoading(false);
      if (cart.length === 0) setPromoError('');
      return;
    }
    const venueId = venue.id;
    let cancelled = false;
    setQuote(null);
    setPromoLoading(true);
    setPromoError('');
    api.quotePromo({ venueId, code: appliedCode, items: checkoutItems })
      .then(next => {
        if (cancelled) return;
        setQuote(next);
        setPromoInput(next.code);
      })
      .catch(err => {
        if (cancelled) return;
        setQuote(null);
        setAppliedCode(null);
        setPromoError(translateApiError(err, 'register.promoInvalid'));
      })
      .finally(() => {
        if (!cancelled) setPromoLoading(false);
      });
    return () => { cancelled = true; };
  }, [appliedCode, cart.length, checkoutItems, quoteNonce, venue]);
  const gridCartCount = cart.filter(l => gridZoneIds.has(l.zoneId)).reduce((s, l) => s + l.quantity, 0);

  useEffect(() => {
    const needed = Math.max(0, cartCount - 1);
    setGuestNameInputs(prev => {
      if (prev.length === needed) return prev;
      const next = prev.slice(0, needed);
      while (next.length < needed) next.push('');
      return next;
    });
  }, [cartCount]);

  const ticketsLabel = (count: number) => t('register.totalTickets', {
    count,
    tickets: t('register.tickets', { count }),
  });

  const [depositOpen, setDepositOpen] = useState(false);
  const toggleSeat = (zone: Zone, seat: Seat, table?: ZoneTable) => {
    const config = venue?.gridLayout?.furniture?.find(t => t.row === table?.row && t.col === table?.col);
    const chairs = table ? chairGroup(table.seats ?? [], seat, config, zone.depositMode === 'WHOLE') : [seat];
    if (gift && !cart.some(l => l.seatId === seat.id) && cartCount + chairs.length > gift.quantity) {
      setError('Превышено количество мест по сертификату');
      return;
    }
    if (table && (config?.groups || zone.depositMode === 'WHOLE')) {
      if (table.seats?.length !== table.chairCount || chairs.some(s => s.occupied)) {
        setError(t('errors.seatsAlreadyBooked'));
        return;
      }
      const ids = new Set(chairs.map(s => s.id));
      const bundle = chairs[0].id;
      setCart(prev => {
        const rest = prev.filter(line => !line.seatId || !ids.has(line.seatId));
        if (rest.length !== prev.length) return rest;
        return [...rest, ...chairs.map(s => ({ ...toggleSeatInCart([],zone,s,table)[0], bundle }))];
      });
      return;
    }
    setCart(prev => toggleSeatInCart(prev, zone, seat, table));
  };

  const setGeneralQuantity = (zone: Zone, quantity: number) => {
    if (gift) quantity = Math.min(quantity, gift.quantity - cartCount + (cartQuantityByZone[zone.id] ?? 0));
    const key = `general:${zone.id}`;
    setCart(prev => {
      if (quantity <= 0) return prev.filter(l => l.key !== key);
      const existing = prev.find(l => l.key === key);
      if (existing) return prev.map(l => (l.key === key ? { ...l, quantity } : l));
      return [...prev, { key, zoneId: zone.id, zoneName: zone.name, price: zone.price, quantity }];
    });
  };

  const adjustQuantity = (key: string, delta: number, max: number) => {
    if (gift && delta > 0 && cartCount >= gift.quantity) return;
    setCart(prev => prev
      .map(l => (l.key === key ? { ...l, quantity: Math.min(max, l.quantity + delta) } : l))
      .filter(l => l.quantity > 0));
  };

  const removeLine = (key: string) => setCart(prev => {
    const line = prev.find(l => l.key === key);
    if (line?.bundle) return prev.filter(l => l.bundle !== line.bundle);
    if (line?.tableId && zoneById.get(line.zoneId)?.depositMode === 'WHOLE') return prev.filter(l => l.tableId !== line.tableId);
    return prev.filter(l => l.key !== key);
  });

  const admissionQuantity = admissionZone ? (cartQuantityByZone[admissionZone.id] ?? 0) : 0;
  const admissionAvailable = admissionZone?.available ?? 0;

  // Start the counter at one ticket once the zone is known and not sold out.
  useEffect(() => {
    if (admissionZone && admissionAvailable > 0) {
      setCart(prev => (prev.length === 0
        ? [{ key: `general:${admissionZone.id}`, zoneId: admissionZone.id, zoneName: admissionZone.name, price: admissionZone.price, quantity: 1 }]
        : prev));
    }
  }, [admissionZone, admissionAvailable]);

  const changeAdmissionQuantity = (zone: Zone, quantity: number) => {
    if (!gift && venue) trackAddToCart(venue.slug);
    setGeneralQuantity(zone, quantity);
  };

  const openSeatZone = (zone: Zone) => {
    setLegacySeatZoneId(zone.id);
    if (legacySeatsCache[zone.id]) return;
    setLegacySeatsLoading(true);
    api.getSeats(zone.id)
      .then(seats => setLegacySeatsCache(prev => ({ ...prev, [zone.id]: seats })))
      .finally(() => setLegacySeatsLoading(false));
  };

  const openQuantityZone = (zone: Zone) => {
    if (!cartQuantityByZone[zone.id] && (zone.available ?? 1) > 0) {
      setGeneralQuantity(zone, 1);
    }
    setQuantityModalZoneId(zone.id);
  };

  const handleZoneClick = (zone: Zone) => {
    if (zone.type === 'SEATED') openSeatZone(zone);
    else if (zone.type === 'GENERAL') openQuantityZone(zone);
  };

  const openGridMap = () => {
    setGridCartSnapshot(cart);
    setGridMapOpen(true);
  };

  const closeGridMap = () => {
    setGridMapOpen(false);
    setGridCartSnapshot(null);
  };

  const cancelGridSelection = () => {
    if (gridCartSnapshot) setCart(gridCartSnapshot);
    closeGridMap();
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!venue || cart.length === 0) return;
    if (gift && cartCount !== gift.quantity) return;
    if (!gift && !consent) {
      setConsentMissing(true);
      return;
    }
    const deposits = depositTerms(zones, cart);
    if (e && Object.keys(deposits).length) { setDepositOpen(true); return; }
    setError('');
    setLoading(true);
    if (!gift && venue.generalAdmission) trackAddToCart(venue.slug);
    try {
      const items = toCheckoutItems(cart);
      if (items.some(i => i.seatIds?.length)) {
        try {
          const inventory = await api.getGridData(venue.id);
          const occupied = [
            ...inventory.seats.filter(s => s.occupied).map(s => s.id),
            ...inventory.tables.flatMap(tbl => (tbl.seats ?? []).filter(s => s.occupied).map(s => s.id)),
          ];
          const nextCart = pruneOccupiedSeats(cart, occupied);
          if (nextCart.length !== cart.length) {
            const broken = new Set(cart.filter(line => line.tableId && zoneById.get(line.zoneId)?.depositMode === 'WHOLE' &&
              line.seatId && occupied.includes(line.seatId)).map(line => line.tableId));
            setCart(nextCart.filter(line => !broken.has(line.tableId)));
            const removed = cart.length - nextCart.length;
            setError(t(removed > 1 ? 'errors.seatsAlreadyBooked' : 'errors.seatAlreadyBooked'));
            setLoading(false);
            return;
          }
        } catch {
          // Backend still re-checks availability; continue with local cart.
        }
      }
      const guestNames = namedGuests
        ? guestNameInputs.map(g => g.trim())
        : Array.from({ length: Math.max(0, cartCount - 1) }, (_, i) =>
            t('register.guestPlaceholder', { number: i + 1 }),
          );
      const result = await api.register({
        deposits,
        name: name.trim(),
        phone: (phone ?? '').trim(),
        email: email.trim(),
        venueId: venue.id,
        items,
        ...(guestNames.length > 0 && { guestNames }),
        ...(quote && appliedCode ? { promoCode: quote.code } : {}),
      }, gift?.id);
      if (gift) { onBooked?.(result.id); return; }
      trackInitiateCheckout({ slug: venue.slug, value: result.totalPrice, quantity: cartCount });
      window.location.href = `/ticket?id=${result.id}&new=1`;
    } catch (err: unknown) {
      setError(translateApiError(err, 'register.registerError'));
    } finally {
      setLoading(false);
    }
  };

  if (venueNotFound) {
    return (
      <Layout>
        <div className="flex-1 flex items-center justify-center p-4">
          <div className="text-center">
            <div className="text-4xl mb-2">🔍</div>
            <h1 className="text-xl font-semibold text-gray-700">{t('register.notFoundTitle')}</h1>
            <p className="text-gray-500 mt-1">{t('register.notFoundHint')}</p>
            <SupportContact className="mt-4" />
            <a href="/" className="inline-block mt-4 text-brand hover:underline">{t('common.toAfisha')}</a>
          </div>
        </div>
      </Layout>
    );
  }

  if (!venue) {
    return (
      <Layout>
        <div className="flex-1 flex flex-col items-center justify-center gap-3 p-4 text-center text-gray-400">
          <p>{t('common.loading')}</p>
          <SupportContact />
        </div>
      </Layout>
    );
  }

  const canSubmit = cart.length > 0 && validBuyer(name, phone, email) && (!gift || cartCount === gift.quantity) && (!namedGuests || guestNameInputs.every(g => g.trim()));

  const legacySeatZone = legacySeatZoneId ? zoneById.get(legacySeatZoneId) : undefined;
  const quantityModalZone = quantityModalZoneId ? zoneById.get(quantityModalZoneId) : undefined;

  const zonePrices = zones.filter(z => !isPhantomZone(z)).map(z => z.price);
  const minPrice = zonePrices.length > 0 ? Math.min(...zonePrices) : null;
  const maxPrice = zonePrices.length > 0 ? Math.max(...zonePrices) : null;
  const hasPriceRange = minPrice != null && maxPrice != null && minPrice !== maxPrice;
  const place = [venue.venueName, venue.venueAddress, t('common.city')].filter(Boolean).join(', ');

  const contact = venue.contacts;
  const poster = (
    <div className="mb-6 space-y-4">
      <EventPoster
        name={venue.name}
        slug={venue.slug}
        date={venue.date}
        soon={venue.soon}
        place={place}
        posterImage={effectivePosterSrc(venue)}
        ageRating={venue.ageRating}
        currency={currency}
        minPrice={isPastEvent(venue) || venue.salesDisabled || venue.soon ? null : minPrice}
        hasPriceRange={hasPriceRange}
      />
      <FormattedDescription html={localizedVenueDescription(venue, i18n.language)} className="text-sm text-gray-600 text-left" />
      {contact && <section className="rounded-2xl border p-4 text-left space-y-2 text-sm break-words">
        <h3 className="font-bold text-lg">{contact.name}</h3>
        {contact.address && <p>{contact.address}</p>}
        <p className="whitespace-pre-line">{(i18n.language.startsWith('az') ? contact.az : i18n.language.startsWith('en') ? contact.en : contact.ru) || contact.ru}</p>
        <div className="flex flex-wrap gap-x-4 gap-y-2 font-semibold underline">
          {contact.phone && <a href={'tel:' + contact.phone.replace(/[^+0-9]/g,'')}>{contact.phone}</a>}
          {contact.whatsapp && <a href={'https://wa.me/' + contact.whatsapp.replace(/[^0-9]/g,'')}>WhatsApp</a>}
          {contact.instagram && <a href={contact.instagram}>Instagram</a>}
          {contact.website && <a href={contact.website}>{t('gridMap.website')}</a>}
          {contact.map && <a href={contact.map}>{t('gridMap.openMap')}</a>}
        </div>
      </section>}
    </div>
  );

  // Sales close two hours after the start.
  // A listing-only event (salesDisabled) never sells here: the venue does, contacts are in
  // the description. A SOON event may already have a seat map, but it stays hidden until the
  // date is announced. All of them get the poster and description with a notice instead of the cart.
  const closedNotice = isPastEvent(venue)
    ? { title: t('register.pastTitle'), hint: t('register.pastHint') }
    : venue.salesDisabled
      ? { title: t('register.salesDisabledTitle'), hint: t('register.salesDisabledHint') }
      : venue.soon
        ? { title: t('common.soon'), hint: t('register.soonHint') }
        : null;
  if (closedNotice) {
    return (
      <Layout>
        <div className="flex-1 flex items-start justify-center p-4">
          <div className="w-full max-w-md">
            <BackLink href="/" label={t('common.toAfisha')} className="mb-4" />
            {poster}
            <div className="bg-white rounded-2xl shadow-lg p-6 text-center">
              <h2 className="text-lg font-semibold text-gray-800">{closedNotice.title}</h2>
              <p className="text-gray-500 mt-1">{closedNotice.hint}</p>
              <a href="/" className="inline-block mt-4 text-brand hover:underline">{t('common.toAfisha')}</a>
            </div>
          </div>
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <div className="flex-1 flex items-start justify-center p-4">
      <div className="w-full max-w-md">
        {!gift && <><BackLink href="/" label={t('common.toAfisha')} className="mb-4" />{poster}</>}

        <div className="bg-white rounded-2xl shadow-lg p-6">
          {error && (
            <div className="mb-4 p-3 bg-red-50 text-red-700 rounded-lg text-sm">{error}</div>
          )}
          {!gift && <SupportContact className="mb-4" />}

          <form onSubmit={handleSubmit} className="space-y-4">
            {generalAdmission && (admissionZone ? (
              <AdmissionCounter
                zone={admissionZone}
                limit={gift?.quantity}
                currency={currency}
                quantity={admissionQuantity}
                onChange={qty => changeAdmissionQuantity(admissionZone, qty)}
              />
            ) : (
              <div className="text-center text-gray-400 py-4 text-sm">
                {zonesLoaded ? t('register.soldOut') : t('common.loading')}
              </div>
            ))}

            {hasGridZones && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">{t('register.seats')}</label>
                <button
                  type="button"
                  onClick={openGridMap}
                  className="w-full flex justify-between items-center rounded-xl bg-brand hover:bg-brand-hover active:scale-[0.99] px-4 py-3 text-left text-neutral-950 font-semibold shadow-md transition"
                >
                  <span>
                    {gridCartCount > 0 ? t('register.changeSeats') : t('register.chooseSeats')}
                  </span>
                  {gridCartCount > 0 && (
                    <span className="font-semibold text-sm shrink-0">× {gridCartCount}</span>
                  )}
                </button>
              </div>
            )}

            {gridMapOpen && (
              <VenueGridMap
                venue={venue}
                zones={zones}
                currency={currency}
                cartSeatIds={cartSeatIds}
                cartQuantityByZone={cartQuantityByZone}
                cartQuantityByTable={cartQuantityByTable}
                onZoneOpen={openQuantityZone}
                onSeatToggle={(zone, seat, table) => toggleSeat(zone, seat, table)}
                onClearZone={zone => setGeneralQuantity(zone, 0)}
                onTableOpen={(zone, table) => setQuantityModalTable({ zone, table })}
                onOccupiedSeatIds={ids => setCart(prev => pruneOccupiedSeats(prev, ids))}
                onClose={closeGridMap}
                onCancel={cancelGridSelection}
                quantityModalOpen={!!quantityModalZoneId || !!quantityModalTable}
                giftQuantity={gift?.quantity}
                promoInput={promoInput}
                appliedCode={appliedCode}
                promoShownCode={quote?.code ?? appliedCode}
                promoError={promoError}
                promoLoading={promoLoading}
                onPromoChange={value => setPromoInput(value)}
                onPromoApply={applyPromo}
                onPromoClear={clearPromo}
                quote={quote}
              />
            )}

            {cardZones.length > 0 && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  {hasGridZones ? t('register.otherZones') : t('register.zone')}
                </label>
                <div className="grid grid-cols-1 gap-2">
                  {cardZones.map(z => {
                    const inCartQty = cartQuantityByZone[z.id] ?? 0;
                    const isEmpty = (z.available ?? 0) <= inCartQty;
                    return (
                      <button
                        key={z.id}
                        type="button"
                        disabled={isEmpty}
                        onClick={() => handleZoneClick(z)}
                        className={[
                          'flex justify-between items-center rounded-xl border-2 px-4 py-3 text-left transition-colors',
                          inCartQty > 0 || legacySeatZoneId === z.id
                            ? 'border-brand bg-brand/10'
                            : isEmpty
                              ? 'border-gray-100 bg-gray-50 opacity-50 cursor-not-allowed'
                              : 'border-gray-200 hover:border-brand',
                        ].join(' ')}
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="font-medium text-gray-800">{z.name}</span>
                            {z.type === 'SEATED' && (
                              <span className="text-xs bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded">{t('register.withSeats')}</span>
                            )}
                          </div>
                          <div className="text-sm text-gray-500 mt-0.5">
                            {formatPrice(z.price, currency)}
                            {z.available !== undefined && (
                              <span className={z.available <= 5 ? 'text-amber-600 ml-1' : 'ml-1'}>
                                · {t('register.seatsCount', { count: z.available })}
                              </span>
                            )}
                          </div>
                        </div>
                        {inCartQty > 0 && (
                          <span className="text-brand font-semibold text-sm shrink-0">× {inCartQty}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {legacySeatZoneId && legacySeatZone && (
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-2">
                  {t('register.seatsLabel', { name: legacySeatZone.name })}
                </label>
                {legacySeatsLoading ? (
                  <div className="text-center text-gray-400 py-4 text-sm">{t('common.loading')}</div>
                ) : (
                  <SeatPicker
                    seats={legacySeatsCache[legacySeatZoneId] ?? []}
                    selectedSeatIds={cartSeatIds}
                    onToggle={seat => toggleSeat(legacySeatZone, seat)}
                  />
                )}
              </div>
            )}

            {tableZones.length > 0 && (
              <div className="space-y-3">
                <label className="block text-sm font-medium text-gray-700">{t('register.tables')}</label>
                {tableZones.map(zone => (
                  <div key={zone.id}>
                    {tableZones.length > 1 && (
                      <div className="text-xs text-gray-500 mb-1">{zone.name} · {formatPrice(zone.price, currency)}</div>
                    )}
                    <TablePicker
                      tables={tablesByZone[zone.id] ?? []}
                      selectedSeatIds={cartSeatIds}
                      onOpen={table => setQuantityModalTable({ zone, table })}
                    />
                  </div>
                ))}
              </div>
            )}

            {cart.length > 0 && !generalAdmission && (
              <div data-testid="cart" className="bg-gray-50 rounded-xl p-3 space-y-2 border border-gray-200">
                <div className="text-sm font-medium text-gray-700">{t('register.cart')}</div>
                <div className="space-y-1.5">
                  {basketRows(cart).map(line => {
                    const max = line.tableId
                      ? (line.tableAvailable ?? Infinity)
                      : (zoneById.get(line.zoneId)?.available ?? Infinity);
                    return (
                      <div key={line.key} data-testid="cart-item" className="flex items-center justify-between text-sm gap-2">
                        <div className="min-w-0 truncate">
                          <span className="text-gray-800">{line.zoneName}</span>
                          {line.tableNumber !== undefined && (
                            <span className="text-gray-400"> · {t('register.tableLine', { number: line.tableNumber })}</span>
                          )}
                          {line.rowNumber && <span> · {t('seatPicker.row', { row: line.rowNumber })}</span>}
                          {line.bundle && line.quantity > 1 && <strong> × {line.quantity}</strong>}
                          {line.seatLabel && (
                            <span className="text-gray-400"> · {t('register.seatLine', { number: line.seatLabel })}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {line.seatId ? (
                            <button
                              type="button"
                              data-testid="cart-remove"
                              aria-label={t('gridMap.removeSeat', { label: line.seatLabel })}
                              onClick={() => removeLine(line.key)}
                              className="text-red-400 hover:text-red-600 text-xs px-1"
                            >
                              ✕
                            </button>
                          ) : (
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => adjustQuantity(line.key, -1, max)}
                                className="w-5 h-5 rounded bg-gray-200 text-gray-700 hover:bg-gray-300 text-xs leading-none"
                              >
                                –
                              </button>
                              <span className="w-4 text-center text-xs">{line.quantity}</span>
                              <button
                                type="button"
                                onClick={() => adjustQuantity(line.key, 1, max)}
                                disabled={line.quantity >= max}
                                className="w-5 h-5 rounded bg-gray-200 text-gray-700 hover:bg-gray-300 text-xs leading-none disabled:opacity-40"
                              >
                                +
                              </button>
                            </div>
                          )}
                          <span className="text-gray-500 text-xs w-16 text-right shrink-0">
                            {formatPrice(line.price * line.quantity, currency)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div data-testid="cart-total" className="border-t border-gray-200 pt-2 space-y-1 text-sm">
                  {quote && (
                    <>
                      <div className="flex justify-between text-gray-500">
                        <span>{t('register.promoSubtotal')}</span>
                        <span>{formatPrice(quote.subtotal, currency)}</span>
                      </div>
                      <div data-testid="cart-discount" className="flex justify-between text-brand">
                        <span>{t('register.promoDiscount', { code: quote.code })}</span>
                        <span>−{formatPrice(quote.discount, currency)}</span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between items-center font-semibold text-gray-800">
                    <span>{ticketsLabel(cartCount)}</span>
                    <span>{formatPrice(payable, currency)}</span>
                  </div>
                </div>
              </div>
            )}

            <BuyerFields {...{name, phone, email, setName, setPhone, setEmail}} />

            {cartCount > 1 && (
              <div>
                <label className="flex items-center gap-2 text-sm text-gray-700">
                  <input
                    type="checkbox"
                    checked={namedGuests}
                    onChange={e => setNamedGuests(e.target.checked)}
                    className="rounded border-gray-300"
                  />
                  {t('register.nameOtherGuests', { count: cartCount - 1 })}
                </label>
                {!namedGuests ? (
                  <p className="text-xs text-gray-400 mt-1">
                    {t('register.guestDefaultHint')}
                  </p>
                ) : (
                  <div data-clarity-mask="true" className="space-y-2 mt-2">
                    {guestNameInputs.map((val, i) => (
                      <input
                        key={i}
                        type="text"
                        placeholder={t('register.guestPlaceholder', { number: i + 1 })}
                        className="w-full border border-gray-300 rounded-lg px-4 py-2.5 focus:outline-none focus:ring-2 focus:ring-brand/40 focus:border-brand"
                        value={val}
                        onChange={e => setGuestNameInputs(g => g.map((x, idx) => (idx === i ? e.target.value : x)))}
                        required
                      />
                    ))}
                  </div>
                )}
              </div>
            )}

            {!gift && <PromoCodeField
                id="promo-code"
                testId="promo-code"
                applyTestId="promo-apply"
                tone="form"
                input={promoInput}
                appliedCode={appliedCode}
                shownCode={quote?.code ?? appliedCode}
                loading={promoLoading}
                error={promoError}
                onChange={setPromoInput}
                onApply={applyPromo}
                onClear={clearPromo}
              />}

            {!gift && cartTotal > 0 && (
              <div className="p-4 bg-brand/10 border border-brand/30 rounded-xl space-y-1">
                {quote && (
                  <>
                    <div className="flex justify-between text-sm text-brand">
                      <span>{t('register.promoSubtotal')}</span>
                      <span>{formatPrice(quote.subtotal, currency)}</span>
                    </div>
                    <div className="flex justify-between text-sm text-brand">
                      <span>{t('register.promoDiscount', { code: quote.code })}</span>
                      <span>−{formatPrice(quote.discount, currency)}</span>
                    </div>
                  </>
                )}
                <div className="flex justify-between items-center">
                  <span className="text-sm text-brand">
                    {ticketsLabel(cartCount)}
                  </span>
                  <span className="text-2xl font-bold text-brand">{formatPrice(payable, currency)}</span>
                </div>
              </div>
            )}

            {gift ? <p className="font-semibold" aria-live="polite">Выбрано {cartCount} из {gift.quantity} · К оплате 0 ₼</p> : <div>
              <label className="flex items-start gap-2 text-sm text-gray-700">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={e => {
                    setConsent(e.target.checked);
                    if (e.target.checked) setConsentMissing(false);
                  }}
                  data-testid="consent-checkbox"
                  aria-invalid={consentMissing}
                  className="mt-0.5 rounded border-gray-300 accent-brand"
                />
                <span>
                  {t('register.consentBefore')}
                  <a
                    href="/terms"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-brand hover:underline"
                  >
                    {t('legal.terms')}
                  </a>
                  {t('register.consentMiddle')}
                  <a
                    href="/privacy-policy"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-brand hover:underline"
                  >
                    {t('register.consentPolicyLink')}
                  </a>
                  {t('register.consentAfter')}
                </span>
              </label>
              {consentMissing && (
                <p role="alert" data-testid="consent-error" className="text-xs text-red-500 mt-1">
                  {t('register.consentRequired')}
                </p>
              )}
            </div>}

            <button
              type="submit"
              data-testid="register-submit"
              disabled={loading || promoLoading || !canSubmit}
              className="w-full py-3 bg-green-600 text-white rounded-xl font-semibold hover:bg-green-700 disabled:opacity-50 transition-colors"
            >
              <span data-testid="cart-checkout">
                {loading ? t('register.buying') : gift ? 'Забронировать и погасить сертификат' : t('register.buy')}
              </span>
            </button>
          </form>
        </div>
      </div>
      </div>

      {depositOpen && <DepositDialog zones={zones} cart={cart} close={() => setDepositOpen(false)}
        confirm={() => { setDepositOpen(false); void handleSubmit(); }} />}
      {quantityModalZone && (
        <QuantityModal
          title={quantityModalZone.name + depositDescription(quantityModalZone)}
          price={quantityModalZone.price}
          currency={currency}
          quantity={cartQuantityByZone[quantityModalZone.id] ?? 0}
          max={Math.min(quantityModalZone.available ?? Infinity, gift ? gift.quantity - cartCount + (cartQuantityByZone[quantityModalZone.id] ?? 0) : Infinity)}
          onChange={qty => setGeneralQuantity(quantityModalZone, qty)}
          onClose={() => setQuantityModalZoneId(null)}
        />
      )}

      {quantityModalTable && (
        <TableSeatPicker
          config={venue.gridLayout?.furniture?.find(t =>
            t.row === quantityModalTable.table.row && t.col === quantityModalTable.table.col)}
          whole={quantityModalTable.zone.depositMode === 'WHOLE'}
          zoneName={quantityModalTable.zone.name + depositDescription(quantityModalTable.zone)}
          table={quantityModalTable.table}
          seats={quantityModalTable.table.seats ?? []}
          selectedSeatIds={cartSeatIds}
          price={quantityModalTable.zone.price}
          currency={currency}
          onToggle={seat => toggleSeat(quantityModalTable.zone, seat, quantityModalTable.table)}
          onClose={() => setQuantityModalTable(null)}
        />
      )}
    </Layout>
  );
}
