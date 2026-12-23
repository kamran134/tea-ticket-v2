export interface TicketEmailInput {
  jobId: string;
  checkoutId: string;
  recipient: string;
  subject: string;
  html: string;
  text: string;
  qrPng?: Buffer;
  /** PDF copy of the ticket; absent if it could not be built (the email still goes out). */
  ticketPdf?: { filename: string; content: Buffer };
  replyTo?: string;
}

export interface TicketEmailSender {
  send(input: TicketEmailInput): Promise<{ providerMessageId: string }>;
}

export class TransientEmailError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'TransientEmailError';
  }
}

export class PermanentEmailError extends Error {
  constructor(
    message: string,
    readonly code: string,
  ) {
    super(message);
    this.name = 'PermanentEmailError';
  }
}

export type EnqueueTicketEmailResult =
  | { status: 'enqueued'; jobId: string }
  | { status: 'exists' }
  | { status: 'skipped'; reason: 'no_email' };
