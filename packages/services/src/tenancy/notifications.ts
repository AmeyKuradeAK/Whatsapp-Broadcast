// Dashboard notifications for one tenant. Texts are short, plain and free of secrets.

import {
  listNotifications,
  markNotificationRead,
  type NotificationItem,
  notificationItem,
  putNotification,
  type TenantContext,
} from '@wbsaas/db';
import { isoNow, resolveDeps, type ServiceDeps } from '../deps.ts';

export interface NotifyInput {
  readonly kind: string;
  readonly text: string;
}

export async function notify(
  deps: ServiceDeps,
  ctx: TenantContext,
  input: NotifyInput,
): Promise<void> {
  const resolved = resolveDeps(deps);
  const epochSeconds = Math.floor(resolved.clock().getTime() / 1000);
  const item = notificationItem({
    tid: ctx.tenantId,
    epochSeconds,
    ulid: resolved.newId(),
    kind: input.kind,
    text: input.text,
  });
  await putNotification(deps.db.tenant(ctx), item);
}

export async function listNotificationsFor(
  deps: ServiceDeps,
  ctx: TenantContext,
  limit?: number,
): Promise<NotificationItem[]> {
  return listNotifications(deps.db.tenant(ctx), limit);
}

export async function markRead(
  deps: ServiceDeps,
  ctx: TenantContext,
  key: { pk: string; sk: string },
): Promise<void> {
  const resolved = resolveDeps(deps);
  await markNotificationRead(deps.db.tenant(ctx), key, isoNow(resolved.clock));
}
