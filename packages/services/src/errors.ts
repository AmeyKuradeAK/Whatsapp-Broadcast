// Typed service errors. Each carries a stable `code`. Messages never include tokens, phone
// numbers, template text or Meta's raw response body.

import type { TemplateErrorCode } from '@wbsaas/core';

export class ServiceError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'ServiceError';
    this.code = code;
  }
}

/** The actor's role does not allow the action, or the actor is not a member of the tenant. */
export class ForbiddenError extends ServiceError {
  constructor() {
    super('FORBIDDEN', 'Your role does not allow this action');
    this.name = 'ForbiddenError';
  }
}

/** The tenant is suspended, closed, or has the service switched off. */
export class ServiceDisabledError extends ServiceError {
  constructor(service: string) {
    super('SERVICE_DISABLED', `The ${service} service is not enabled for this tenant`);
    this.name = 'ServiceDisabledError';
  }
}

export class TenantNotFoundError extends ServiceError {
  constructor() {
    super('TENANT_NOT_FOUND', 'Tenant not found');
    this.name = 'TenantNotFoundError';
  }
}

export class InvalidInputError extends ServiceError {
  constructor(reason: string) {
    super('INVALID_INPUT', `Invalid input: ${reason}`);
    this.name = 'InvalidInputError';
  }
}

/** Meta rejected the pasted access token (code 190 or HTTP 401). */
export class TokenInvalidError extends ServiceError {
  constructor() {
    super('TOKEN_INVALID', 'Meta did not accept this access token');
    this.name = 'TokenInvalidError';
  }
}

/** Meta refused the WhatsApp Business account ID for this token (not found or no access). */
export class WabaNotAccessibleError extends ServiceError {
  constructor() {
    super(
      'WABA_NOT_ACCESSIBLE',
      'This WhatsApp Business account is not accessible with this token',
    );
    this.name = 'WabaNotAccessibleError';
  }
}

export class NoPhoneNumbersError extends ServiceError {
  constructor() {
    super('NO_PHONE_NUMBERS', 'This WhatsApp Business account has no phone numbers');
    this.name = 'NoPhoneNumbersError';
  }
}

export interface PhoneNumberChoice {
  readonly phoneNumberId: string;
  /** Masked for display, for example +91 ******3210. Never the full number. */
  readonly displayNumber: string;
}

/** More than one number is on the account and the caller did not pick one. */
export class PhoneNumberChoiceRequiredError extends ServiceError {
  readonly choices: readonly PhoneNumberChoice[];

  constructor(choices: readonly PhoneNumberChoice[]) {
    super('PHONE_NUMBER_CHOICE_REQUIRED', 'Choose the phone number to connect');
    this.name = 'PhoneNumberChoiceRequiredError';
    this.choices = choices;
  }
}

export class PhoneNumberNotOnWabaError extends ServiceError {
  constructor() {
    super('PHONE_NUMBER_NOT_ON_WABA', 'That phone number is not on this WhatsApp Business account');
    this.name = 'PhoneNumberNotOnWabaError';
  }
}

/** One of the phone number or the WABA is already routed to another tenant. Nothing was written. */
export class NumberAlreadyConnectedError extends ServiceError {
  constructor() {
    super(
      'NUMBER_ALREADY_CONNECTED',
      'This phone number is already connected to another workspace',
    );
    this.name = 'NumberAlreadyConnectedError';
  }
}

export class AccountNotFoundError extends ServiceError {
  constructor() {
    super('ACCOUNT_NOT_FOUND', 'WhatsApp account not found');
    this.name = 'AccountNotFoundError';
  }
}

export class AccountNotConnectedError extends ServiceError {
  constructor() {
    super('ACCOUNT_NOT_CONNECTED', 'This WhatsApp account is not connected');
    this.name = 'AccountNotConnectedError';
  }
}

export class TemplateInvalidError extends ServiceError {
  readonly templateCode: TemplateErrorCode;

  constructor(templateCode: TemplateErrorCode) {
    super('TEMPLATE_INVALID', `Template rejected: ${templateCode}`);
    this.name = 'TemplateInvalidError';
    this.templateCode = templateCode;
  }
}

export class TemplateNotApprovedError extends ServiceError {
  constructor() {
    super('TEMPLATE_NOT_APPROVED', 'Only an approved template can be sent');
    this.name = 'TemplateNotApprovedError';
  }
}

export class CampaignNotFoundError extends ServiceError {
  constructor() {
    super('CAMPAIGN_NOT_FOUND', 'Campaign not found');
    this.name = 'CampaignNotFoundError';
  }
}

export class TemplateNotFoundError extends ServiceError {
  constructor() {
    super('TEMPLATE_NOT_FOUND', 'Template not found for this account');
    this.name = 'TemplateNotFoundError';
  }
}
