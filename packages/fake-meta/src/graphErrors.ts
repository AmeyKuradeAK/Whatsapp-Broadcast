// Error bodies the fake returns when a test injects an error. Codes are the classifier table in
// @wbsaas/core (metaErrors.ts) plus the codes from the Meta error table checked on 2026-12-24.
// The HTTP status is this fake's choice, except 190 (401) and the throughput codes (429), which
// the classifier reads from the code first anyway.

export interface InjectableError {
  readonly code: number;
  readonly httpStatus: number;
  readonly title: string;
  readonly details: string;
}

export interface GraphErrorBody {
  readonly error: {
    readonly message: string;
    readonly type: string;
    readonly code: number;
    readonly error_data: { readonly messaging_product: 'whatsapp'; readonly details: string };
    readonly fbtrace_id: string;
  };
}

export const INJECTABLE_ERRORS: readonly InjectableError[] = [
  {
    code: 131049,
    httpStatus: 400,
    title: 'Per-user marketing limit',
    details:
      'This message was not delivered to maintain healthy ecosystem engagement. Retrying does not guarantee delivery.',
  },
  {
    code: 131050,
    httpStatus: 400,
    title: 'User stopped marketing messages',
    details: 'This recipient has chosen to stop receiving marketing messages from your business.',
  },
  {
    code: 131047,
    httpStatus: 400,
    title: 'Outside the 24 hour window',
    details:
      'More than 24 hours have passed since the recipient last replied to the sender number.',
  },
  {
    code: 131048,
    httpStatus: 400,
    title: 'Spam rate limit',
    details: 'There are restrictions on how many messages can be sent from this phone number.',
  },
  {
    code: 131042,
    httpStatus: 400,
    title: 'Payment problem',
    details: 'There was an error related to your payment method.',
  },
  {
    code: 190,
    httpStatus: 401,
    title: 'Error validating access token',
    details: 'Your access token has expired or is invalid.',
  },
  {
    code: 368,
    httpStatus: 400,
    title: 'Account restricted',
    details:
      'The WhatsApp Business Account associated with the app has been restricted or disabled for violating a platform policy.',
  },
  {
    code: 130429,
    httpStatus: 429,
    title: 'Rate limit hit',
    details: 'Cloud API message throughput has been reached.',
  },
  {
    code: 80007,
    httpStatus: 429,
    title: 'Account rate limit',
    details: 'The WhatsApp Business Account has reached its rate limit.',
  },
  {
    code: 131056,
    httpStatus: 400,
    title: 'Pair rate limit',
    details:
      'Too many messages sent from the sender phone number to the same recipient phone number in a short period of time.',
  },
  {
    code: 131026,
    httpStatus: 400,
    title: 'Message undeliverable',
    details: 'Unable to deliver message to this recipient.',
  },
  {
    code: 132000,
    httpStatus: 400,
    title: 'Parameter count mismatch',
    details: 'The number of variable parameter values did not match the template.',
  },
  {
    code: 132001,
    httpStatus: 400,
    title: 'Template not found',
    details:
      'The template does not exist in the specified language or the template has not been approved.',
  },
  {
    code: 132007,
    httpStatus: 400,
    title: 'Template policy violation',
    details: 'Template content violates a WhatsApp policy.',
  },
  {
    code: 132012,
    httpStatus: 400,
    title: 'Parameter format',
    details: 'Variable parameter values formatted incorrectly.',
  },
  {
    code: 132015,
    httpStatus: 400,
    title: 'Template paused',
    details: 'Template is paused due to low quality so it cannot be sent in a template message.',
  },
  {
    code: 132016,
    httpStatus: 400,
    title: 'Template disabled',
    details: 'Template has been paused too many times and is now permanently disabled.',
  },
  {
    code: 131063,
    httpStatus: 400,
    title: 'Marketing templates disabled on Cloud API',
    details:
      'Your template is categorized as Marketing, but marketing templates are currently disabled for your Cloud API configuration.',
  },
  {
    code: 131064,
    httpStatus: 400,
    title: 'Messaging limit from template classification',
    details:
      'This account has reached its messaging limit due to template classification violations.',
  },
  {
    code: 131057,
    httpStatus: 400,
    title: 'Business account in maintenance mode',
    details: 'The WhatsApp Business account is in maintenance mode.',
  },
  {
    code: 133016,
    httpStatus: 400,
    title: 'Too many registration attempts',
    details:
      'Registration or Deregistration failed because there were too many attempts for this phone number in a short period of time.',
  },
  {
    code: 135000,
    httpStatus: 400,
    title: 'Unknown error with request parameters',
    details: 'Message failed to send because of an unknown error with your request parameters.',
  },
  {
    code: 131066,
    httpStatus: 400,
    title: 'Message not delivered to this user',
    details:
      'The marketing message was not delivered to this user based on template quality or price.',
  },
];

export function findInjectableError(code: number): InjectableError | undefined {
  return INJECTABLE_ERRORS.find((entry) => entry.code === code);
}

/** Graph-shaped error body: `error.message`, `type`, `code`, `error_data`, `fbtrace_id`. */
export function graphErrorBody(code: number, title: string, details: string): GraphErrorBody {
  return {
    error: {
      message: `(#${code}) ${title}`,
      type: 'OAuthException',
      code,
      error_data: { messaging_product: 'whatsapp', details },
      fbtrace_id: 'FAKE-TRACE',
    },
  };
}
