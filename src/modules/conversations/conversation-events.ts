import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Subject } from 'rxjs';

/**
 * Membership changes that live connections must follow at once: someone removed from a room
 * (or who left it) stops receiving what is typed there, and a deleted room closes for everyone.
 */
@Injectable()
export class ConversationEvents implements OnModuleDestroy {
  readonly memberRemoved$ = new Subject<{ conv: string; userId: string }>();
  readonly closed$ = new Subject<{ conv: string }>();

  onModuleDestroy() {
    this.memberRemoved$.complete();
    this.closed$.complete();
  }
}
