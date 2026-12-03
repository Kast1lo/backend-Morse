import type { PublicProfile } from '../../users/interfaces/user.interface';

export interface ConversationView {
  id: string;
  kind: 'DIRECT' | 'ROOM';
  /** Rooms only. */
  title: string | null;
  createdAt: Date;
  members: PublicProfile[];
}
