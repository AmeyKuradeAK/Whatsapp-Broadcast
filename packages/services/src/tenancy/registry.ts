// Service switches and the send gate. A service key is checked by requireService before a route
// or a worker entry point runs. Outbound campaigns are on by default. A tenant sends only when
// its status is active, its sending flag is on, and the outbound service is enabled.

import type { TenantItem } from '@wbsaas/db';
import { ServiceDisabledError } from '../errors.ts';

export const SERVICES = {
  outbound_campaigns: {
    key: 'outbound_campaigns',
    title: 'Outbound campaigns',
    defaultEnabled: true,
    limits: {},
  },
} as const;

export type ServiceKey = keyof typeof SERVICES;

export function isServiceEnabled(tenant: TenantItem, key: ServiceKey): boolean {
  const setting = tenant.services?.[key];
  return setting ? setting.enabled : SERVICES[key].defaultEnabled;
}

/** Throws ServiceDisabledError when the service is switched off for this tenant. */
export function requireService(tenant: TenantItem, key: ServiceKey): void {
  if (!isServiceEnabled(tenant, key)) throw new ServiceDisabledError(key);
}

/** True when a send for this tenant may proceed. The send path (later task) reads this. */
export function tenantCanSend(tenant: TenantItem): boolean {
  return (
    tenant.status === 'active' &&
    tenant.sendingEnabled &&
    isServiceEnabled(tenant, 'outbound_campaigns')
  );
}
