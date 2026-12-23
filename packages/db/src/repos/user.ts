// Platform user profile (USER#<sub> / PROFILE). Written by the operator script that creates a
// tenant and its owner. Never holds a password (sign-in is Cognito's job).

import type { EntityItem } from '../entities.ts';
import { platformKeys } from '../keys.ts';
import type { PlatformRepo, RepoWrite } from '../tenantRepo.ts';

export type UserItem = EntityItem<'user'>;

export async function getUser(platform: PlatformRepo, sub: string): Promise<UserItem | undefined> {
  return (await platform.get(platformKeys.user(sub))) as UserItem | undefined;
}

export function userWrite(item: UserItem): RepoWrite {
  return { put: item };
}
