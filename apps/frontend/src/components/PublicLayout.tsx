import type { ReactNode } from 'react';
import { CookieConsent } from './CookieConsent';
import { Footer } from './Footer';
import { Header } from './Header';
import { CursorSnow, Snowfall } from './Snow';

interface Props {
  children: ReactNode;
  className?: string;
}

/** Shared chrome for public pages: fixed Header + Footer. */
export function PublicLayout({ children, className = '' }: Props) {
  return (
    <div className={`app-bg flex flex-col ${className}`.trim()}>
      <Header />
      <Snowfall />
      <CursorSnow />
      <div className="flex-1 flex flex-col pt-[72px] sm:pt-[86px]">{children}</div>
      <Footer />
      <CookieConsent />
    </div>
  );
}
