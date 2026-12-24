// Alerts. A tenant alert is a notification item (dashboard banner). An operator alert goes to the
// optional ops webhook (SSM /wbsaas/pilot/ops/alert-webhook) in a Slack-compatible {text} body.
// Alerts never throw: a failed alert must not fail the action that raised it. Alert text carries
// codes and ids only, never a token, a phone number or message text, and the webhook URL is never
// logged or returned.
import { notificationItem, type TenantContext } from '@wbsaas/db';
import { epochNow, type OperatorAlert, resolveDeps, type ServiceDeps } from './deps.ts';

export type OperatorAlertResult = 'sent' | 'skipped' | 'failed';

export interface OperatorWebhookOptions {
  /** Returns the webhook URL, or null when no webhook is configured. */
  readonly webhookUrl: () => Promise<string | null>;
  readonly fetch?: typeof fetch;
  readonly timeoutMs?: number;
}

/** Plain text for one alert. Only the fields we set: severity, title, tenant id and a code. */
export function formatOperatorAlert(alert: OperatorAlert): string {
  const parts = [`[${alert.severity}] ${alert.title}`];
  if (alert.tenantId !== undefined) parts.push(`tenant ${alert.tenantId}`);
  if (alert.code !== undefined) parts.push(`code ${alert.code}`);
  return parts.join(' | ');
}

/** Builds the operator alert sink. The returned function never throws. */
export function createOperatorAlertSink(
  options: OperatorWebhookOptions,
): (alert: OperatorAlert) => Promise<OperatorAlertResult> {
  const send = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  return async (alert) => {
    try {
      const url = await options.webhookUrl();
      if (!url) return 'skipped';
      const response = await send(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: formatOperatorAlert(alert) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      return response.ok ? 'sent' : 'failed';
    } catch {
      return 'failed';
    }
  };
}

/** Writes a dashboard notification for the tenant. Returns false when it could not be stored. */
export async function tenantAlert(
  deps: ServiceDeps,
  ctx: TenantContext,
  input: { readonly kind: string; readonly text: string },
): Promise<boolean> {
  const resolved = resolveDeps(deps);
  try {
    await deps.db.tenant(ctx).put(
      notificationItem({
        tid: ctx.tenantId,
        epochSeconds: epochNow(resolved.clock),
        ulid: resolved.newId(),
        kind: input.kind,
        text: input.text,
      }),
    );
    return true;
  } catch {
    return false;
  }
}
