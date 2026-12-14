// Microsoft Clarity: session recordings and heatmaps. Off unless VITE_CLARITY_PROJECT_ID is
// set at build time. Loaded on the public shell only (main.tsx): the ticket page shows the
// QR code and the buyer's contacts, and the admin pages everyone's.

import { safely } from './safely';

type Clarity = ((...args: unknown[]) => void) & { q?: unknown[][] };

declare global {
  interface Window {
    clarity?: Clarity;
  }
}

function projectId(): string | null {
  const id = import.meta.env.VITE_CLARITY_PROJECT_ID?.trim() ?? '';
  return /^[a-z0-9]+$/i.test(id) ? id : null;
}

export function isClarityConfigured(): boolean {
  return projectId() !== null;
}

/** `consentGiven`: the visitor was asked and accepted; Clarity limits itself in Europe without it. */
export function initClarity({ consentGiven }: { consentGiven: boolean }): void {
  safely(() => {
    const id = projectId();
    if (!id || window.clarity) return;

    // Official bootstrap: calls are queued until the script takes over.
    const clarity: Clarity = (...args) => {
      (clarity.q ??= []).push(args);
    };
    window.clarity = clarity;
    if (consentGiven) clarity('consentv2', { ad_Storage: 'granted', analytics_Storage: 'granted' });

    const script = document.createElement('script');
    script.async = true;
    script.src = `https://www.clarity.ms/tag/${id}`;
    document.head.appendChild(script);
  });
}

/** Marks a funnel step, so recordings can be filtered by it. */
export function clarityEvent(name: string): void {
  safely(() => window.clarity?.('event', name));
}
