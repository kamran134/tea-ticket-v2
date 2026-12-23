import { gifts } from '../services/api';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import brandLogo from '../assets/brand-logo.png';
import { changeLanguage } from '../i18n';
import { LANGS, type Lang } from '../i18n/types';
import { SITE_URL } from '../lib/site';
import { ThemeToggle } from './ThemeToggle';
import { shakeOffSnow, shapeSnow } from './Snow';

function HolidayLights() {
  if (import.meta.env.DEV && new URLSearchParams(window.location.search).get('lights') === 'top') {
    return (
      <div className="holiday-lights" aria-hidden="true">
        {Array.from({ length: 40 }, (_, index) => <span key={index} />)}
      </div>
    );
  }

  return (
    <div className="holiday-garland" aria-hidden="true">
      {Array.from({ length: 15 }, (_, index) => (
        <span className="garland-arc" key={index}>
          {Array.from({ length: 7 }, (_, bulb) => <i key={bulb} />)}
        </span>
      ))}
    </div>
  );
}

export function Header() {
  const { t, i18n } = useTranslation();
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const lang = i18n.language as Lang;

  const [showGifts, setShowGifts] = useState(false);
  useEffect(() => {
    gifts<{ enabled: boolean; options: unknown[] }>().then(data => setShowGifts(data.enabled && !!data.options.length)).catch(() => {});
  }, []);
  const sectionLinks = useMemo(() => [
    ...(showGifts ? [{ href: '/gift-cards', label: '🎁 ' + t('header.gifts') }] : []),
    { href: '/', label: t('header.events') },
    { href: '/about', label: t('header.about') },
  ], [t, showGifts]);

  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 0);
    on();
    window.addEventListener('scroll', on, { passive: true });
    return () => window.removeEventListener('scroll', on);
  }, []);

  const handleLangChange = (next: Lang) => {
    void changeLanguage(next);
  };

  return (
    <header
      onClickCapture={shakeOffSnow}
      className={`site-header fixed top-0 left-0 right-0 z-50 ${
        scrolled || open ? 'is-scrolled' : ''
      }`}
    >
      <HolidayLights />
      <div className="site-container flex h-[72px] sm:h-[86px] items-center justify-between gap-3">
        <a ref={shapeSnow} href={SITE_URL} className="snow-logo group block shrink-0 min-w-0">
          <img
            src={brandLogo}
            alt="BIR MANAT BAND"
            width={977}
            height={383}
            className="h-11 sm:h-12 lg:h-[3.25rem] w-auto transition-opacity group-hover:opacity-80"
          />
        </a>

        <nav className="hidden lg:flex items-center gap-4 xl:gap-7 min-w-0">
          {sectionLinks.map(l => (
            <a
              key={l.href}
              ref={shapeSnow}
              href={l.href}
              className="text-[12px] xl:text-[13px] tracking-[0.12em] xl:tracking-[0.18em] uppercase text-[var(--header-muted)] hover:text-[var(--header-accent)] transition-colors whitespace-nowrap"
            >
              {l.label}
            </a>
          ))}
        </nav>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <div className="hidden lg:flex items-center gap-1 mr-1 xl:mr-2">
            {LANGS.map(l => (
              <button
                key={l}
                ref={shapeSnow}
                type="button"
                onClick={() => handleLangChange(l)}
                aria-label={t('header.switchLanguage', { lang: l.toUpperCase() })}
                aria-pressed={l === lang}
                className={`text-[11px] tracking-[0.2em] uppercase px-2 py-1 transition-colors ${
                  l === lang
                    ? 'text-[var(--header-accent)]'
                    : 'text-[var(--header-muted)] hover:text-white'
                }`}
              >
                {l}
              </button>
            ))}
          </div>
          <div className="hidden lg:block">
            <ThemeToggle variant="header" />
          </div>

          <button
            ref={shapeSnow}
            type="button"
            onClick={() => setOpen(o => !o)}
            aria-label={t('common.menu')}
            aria-expanded={open}
            className="snow-cap lg:hidden size-10 grid place-items-center border border-[var(--header-border)] rounded-sm"
          >
            <span className="relative block w-5 h-[2px] bg-white before:content-[''] before:absolute before:-top-1.5 before:left-0 before:w-5 before:h-[2px] before:bg-white after:content-[''] after:absolute after:top-1.5 after:left-0 after:w-5 after:h-[2px] after:bg-white" />
          </button>
        </div>
      </div>

      {open && (
        <div className="lg:hidden border-t border-[var(--header-border)] bg-[#0a0a0a] max-h-[calc(100dvh-72px)] overflow-y-auto">
          <div className="site-container py-6 flex flex-col gap-4">
            {sectionLinks.map(l => (
              <a
                key={l.href}
                href={l.href}
                className="text-sm tracking-[0.2em] uppercase text-[var(--header-muted)] hover:text-[var(--header-accent)]"
                onClick={() => setOpen(false)}
              >
                {l.label}
              </a>
            ))}
            <div className="flex items-center gap-3 pt-4 border-t border-[var(--header-border)]">
              {LANGS.map(l => (
                <button
                  key={l}
                  ref={shapeSnow}
                  type="button"
                  onClick={() => handleLangChange(l)}
                  aria-label={t('header.switchLanguage', { lang: l.toUpperCase() })}
                  aria-pressed={l === lang}
                  className={`text-xs tracking-[0.2em] uppercase px-2 py-1 ${
                    l === lang ? 'text-[var(--header-accent)]' : 'text-[var(--header-muted)]'
                  }`}
                >
                  {l}
                </button>
              ))}
              <ThemeToggle variant="header" />
            </div>
          </div>
        </div>
      )}
    </header>
  );
}
