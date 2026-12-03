/** What the API may show about a user. The password hash is never part of it. */
export interface PublicUser {
  id: string;
  email: string;
  username: string;
  createdAt: Date;
}

/** What anyone signed in may see about another user. */
export interface PublicProfile {
  id: string;
  username: string;
  displayName: string | null;
  bio: string | null;
  /** `/api/avatars/<id>`, or null when there is no avatar. */
  avatarUrl: string | null;
}

export interface PrivacySettings {
  discoverable: boolean;
  showOnlineStatus: boolean;
  whoCanMessage: 'EVERYONE' | 'NOBODY';
}

/** What a user sees about themselves. */
export interface OwnProfile extends PublicProfile {
  email: string;
  createdAt: Date;
  privacy: PrivacySettings;
}

export interface ProfileRow {
  id: string;
  username: string;
  displayName: string | null;
  bio: string | null;
  avatarId: string | null;
}
