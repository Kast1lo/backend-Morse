import type { PublicProfile } from '../users/user.types';

export interface ConversationView {
  id: string;
  kind: 'DIRECT' | 'ROOM';
  createdAt: Date;
  members: PublicProfile[];
}
