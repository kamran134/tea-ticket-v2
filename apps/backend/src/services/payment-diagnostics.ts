import type { Request } from 'express';
import { prisma } from '../db';

// Allowlisted, coarse signals only. A referral is not proof of an embedded browser.
export function clientDetails(ua: string, source?: string) {
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS'
    : /Windows/i.test(ua) ? 'Windows' : /Macintosh/i.test(ua) ? 'macOS' : /Linux/i.test(ua) ? 'Linux' : 'ОС неизвестна';
  const browser = /Telegram/i.test(ua) ? 'Telegram' : /Instagram/i.test(ua) ? 'Instagram'
    : /FBAN|FBAV/i.test(ua) ? 'Facebook' : /; wv\)/i.test(ua) ? 'Android WebView'
    : /Edg[AiOS]*\//i.test(ua) ? 'Edge' : /Firefox|FxiOS/i.test(ua) ? 'Firefox'
    : /Chrome|CriOS/i.test(ua) ? 'Chrome' : /Safari/i.test(ua) ? 'Safari'
    : os === 'iOS' && /AppleWebKit/i.test(ua) ? 'Возможно WebView' : 'Браузер неизвестен';
  const channel = source && ['telegram', 'instagram', 'facebook', 'whatsapp', 'google'].includes(source)
    ? 'источник ' + source : null;
  return [os, browser, channel].filter(Boolean).join(' · ');
}

export function errorSummary(err: unknown) {
  if (!(err instanceof Error)) return 'Внутренняя ошибка';
  if (err.name === 'TimeoutError' || err.name === 'AbortError') return 'Таймаут';
  if (err.name === 'KapitalApiError' && 'errorCode' in err && 'httpStatus' in err) {
    const code = String(err.errorCode);
    return 'Kapital HTTP ' + Number(err.httpStatus) + (/^[a-zA-Z0-9_.-]{1,64}$/.test(code) ? ' · ' + code : '');
  }
  return err instanceof TypeError && err.message === 'fetch failed' ? 'Сетевая ошибка' : 'Внутренняя ошибка';
}

export async function recordClient(req: Request, event: string, link: {
  paymentId?: string; checkoutId?: string; id?: string;
}) {
  try {
    const detail = clientDetails(req.get('user-agent') ?? '', req.get('x-entry-source'));
    await prisma.paymentDiagnostic.createMany({ data: [{ ...link, event, detail }], skipDuplicates: true });
  } catch {
    console.error('[payment-diagnostic] failed to record client event');
  }
}
