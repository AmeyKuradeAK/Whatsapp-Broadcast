// Dashboard notifications (T#<tid> / NTF#<epoch10>#<ulid>, 90 day TTL). Tenant owners see them
// as banners. Operator alerts are a separate channel (services/alerts, later task).

import type { EntityItem } from '../entities.ts';
import { expr } from '../expressions.ts';
import { tenantKeys } from '../keys.ts';
import type { TenantRepo } from '../tenantRepo.ts';

export type NotificationItem = EntityItem<'notification'>;

export const NOTIFICATION_TTL_SECONDS = 90 * 24 * 60 * 60;

export function notificationItem(input: {
  tid: string;
  epochSeconds: number;
  ulid: string;
  kind: string;
  text: string;
}): NotificationItem {
  return {
    ...tenantKeys.notification(input.tid, input.epochSeconds, input.ulid),
    v: 1,
    t: 'notification',
    kind: input.kind,
    text: input.text,
    readAt: null,
    ttl: input.epochSeconds + NOTIFICATION_TTL_SECONDS,
  };
}

export async function putNotification(tenant: TenantRepo, item: NotificationItem): Promise<void> {
  await tenant.put(item);
}

export async function listNotifications(
  tenant: TenantRepo,
  limit = 25,
): Promise<NotificationItem[]> {
  const prefix = tenantKeys.notificationsPrefix(tenant.tenantId);
  const page = await tenant.query(prefix.pk, { skPrefix: prefix.skPrefix, forward: false, limit });
  return page.items as NotificationItem[];
}

/** Marks one notification read. Fails the condition when the row does not exist. */
export async function markNotificationRead(
  tenant: TenantRepo,
  key: { pk: string; sk: string },
  at: string,
): Promise<void> {
  await tenant.update(key, { set: { readAt: at } }, { condition: expr.attributeExists('pk') });
}
