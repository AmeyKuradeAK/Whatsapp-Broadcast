// `user_preferences` webhook field: a user stopped or resumed marketing messages (Meta reference,
// checked 2026-12-24). The preference applies to the user, never to a parent BSUID.
import { z } from 'zod';

const preferenceSchema = z
  .object({
    wa_id: z.string().optional(),
    user_id: z.string().optional(),
    parent_user_id: z.string().optional(),
    detail: z.string().optional(),
    category: z.string(),
    value: z.string(),
    timestamp: z.number(),
  })
  .refine((preference) => preference.wa_id !== undefined || preference.user_id !== undefined, {
    message: 'user identity missing: wa_id or user_id',
  });

export const userPreferencesValueSchema = z.object({
  messaging_product: z.string(),
  metadata: z.object({
    display_phone_number: z.string().optional(),
    phone_number_id: z.string(),
  }),
  user_preferences: z.array(preferenceSchema),
});

export type UserPreferencesValue = z.infer<typeof userPreferencesValueSchema>;
export type UserPreference = UserPreferencesValue['user_preferences'][number];
