// Account state reads and the app subscription on a Messaging account. Quality rating and the
// messaging limit tier feed the account health screen (plan section 5.1, preflight).
import { z } from 'zod';
import type { MetaClient } from './client.ts';
import { accountPaths, type MetaAccountRef } from './paths.ts';
import { parseResponse } from './responses.ts';

export const PHONE_FIELDS = [
  'id',
  'display_phone_number',
  'verified_name',
  'quality_rating',
  'status',
  'code_verification_status',
  'whatsapp_business_manager_messaging_limit',
] as const;

const phoneSchema = z.object({
  id: z.string(),
  display_phone_number: z.string().optional(),
  verified_name: z.string().optional(),
  quality_rating: z.string().optional(),
  status: z.string().optional(),
  code_verification_status: z.string().optional(),
  whatsapp_business_manager_messaging_limit: z.string().optional(),
});

export interface PhoneNumberDetails {
  readonly id: string;
  readonly displayPhoneNumber: string | null;
  readonly verifiedName: string | null;
  readonly qualityRating: string | null;
  readonly status: string | null;
  readonly codeVerificationStatus: string | null;
  readonly messagingLimitTier: string | null;
}

function toDetails(phone: z.infer<typeof phoneSchema>): PhoneNumberDetails {
  return {
    id: phone.id,
    displayPhoneNumber: phone.display_phone_number ?? null,
    verifiedName: phone.verified_name ?? null,
    qualityRating: phone.quality_rating ?? null,
    status: phone.status ?? null,
    codeVerificationStatus: phone.code_verification_status ?? null,
    messagingLimitTier: phone.whatsapp_business_manager_messaging_limit ?? null,
  };
}

const fields = PHONE_FIELDS.join(',');

export async function getPhoneNumber(
  client: MetaClient,
  ref: MetaAccountRef,
): Promise<PhoneNumberDetails> {
  const path = accountPaths(ref).phone();
  const raw = await client.request(ref, { method: 'GET', path, query: { fields } });
  return toDetails(parseResponse(phoneSchema, raw, path));
}

export async function listPhoneNumbers(
  client: MetaClient,
  ref: MetaAccountRef,
): Promise<PhoneNumberDetails[]> {
  const path = accountPaths(ref).phoneNumbers();
  const raw = await client.request(ref, { method: 'GET', path, query: { fields } });
  const list = parseResponse(z.object({ data: z.array(phoneSchema) }), raw, path);
  return list.data.map(toDetails);
}

/** Subscribes the app to the Messaging account's webhook fields. */
export async function subscribeApp(client: MetaClient, ref: MetaAccountRef): Promise<boolean> {
  const path = accountPaths(ref).subscribedApps();
  const raw = await client.request(ref, { method: 'POST', path, body: {} });
  return parseResponse(z.object({ success: z.boolean() }), raw, path).success;
}
