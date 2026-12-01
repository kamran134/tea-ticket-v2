import rateLimit from 'express-rate-limit';
import { ErrorCodes, fail, isTestMode } from '../errors';

export const PAYMENT_REQUEST_RATE_WINDOW_MS = 5 * 60 * 1000;
export const PAYMENT_REQUEST_RATE_MAX = 20;

/**
 * Link checkout holds no seats, so it only needs flood protection. Its window is much shorter
 * than the booking limit (see register-rate-limit), which must outlast a seat hold.
 */
export function createPaymentRequestRateLimit() {
  return rateLimit({
    windowMs: PAYMENT_REQUEST_RATE_WINDOW_MS,
    limit: PAYMENT_REQUEST_RATE_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    skip: () => isTestMode(),
    handler: (_req, res) => {
      fail(res, 429, ErrorCodes.RATE_LIMITED, 'Too many attempts. Please try again later');
    },
  });
}
