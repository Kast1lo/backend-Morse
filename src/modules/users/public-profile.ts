import { avatarUrl } from './avatar/avatar.service';
import type { ProfileRow, PublicProfile } from './interfaces/user.interface';

/** The columns of a public profile: what other users may see. */
export const PROFILE_FIELDS = {
  id: true,
  username: true,
  displayName: true,
  bio: true,
  avatarId: true,
} as const;

export function toPublicProfile({
  avatarId,
  ...profile
}: ProfileRow): PublicProfile {
  return { ...profile, avatarUrl: avatarUrl(avatarId) };
}
