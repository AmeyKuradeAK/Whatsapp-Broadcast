// Path builder for Graph calls. Two ids name an account:
//   - the phone number ID (`phoneNumberId`), used by message sends and phone details;
//   - the Messaging account ID (`wabaId`), used by templates, phone number lists and app
//     subscriptions. It is the value the plan calls waba_id.
// Plan M18: from 2028 APIs that take a phone number ID in the path must take the WAAC ID. The
// single switch for that is `phoneIdFor`. Until then the mode stays `phone_number_id`.

export interface MetaAccountRef {
  readonly phoneNumberId: string;
  /** Messaging account ID (the WABA id of today's Graph API). */
  readonly wabaId: string;
  /** WhatsApp account (WAAC) ID. Only read in `waac` mode. */
  readonly waacId?: string;
}

export type PhoneIdMode = 'phone_number_id' | 'waac';

/** The phone identifier used in paths. The one place that changes for the 2028 account model. */
export function phoneIdFor(ref: MetaAccountRef, mode: PhoneIdMode = 'phone_number_id'): string {
  if (mode === 'phone_number_id') {
    return ref.phoneNumberId;
  }
  if (ref.waacId === undefined || ref.waacId.length === 0) {
    throw new Error('waac mode needs a waacId on the account reference');
  }
  return ref.waacId;
}

export interface AccountPaths {
  phone(): string;
  messages(): string;
  phoneNumbers(): string;
  subscribedApps(): string;
  templates(): string;
}

/** Relative paths (no version, no host) for one account. */
export function accountPaths(
  ref: MetaAccountRef,
  mode: PhoneIdMode = 'phone_number_id',
): AccountPaths {
  const phone = phoneIdFor(ref, mode);
  return {
    phone: () => `/${phone}`,
    messages: () => `/${phone}/messages`,
    phoneNumbers: () => `/${ref.wabaId}/phone_numbers`,
    subscribedApps: () => `/${ref.wabaId}/subscribed_apps`,
    templates: () => `/${ref.wabaId}/message_templates`,
  };
}
