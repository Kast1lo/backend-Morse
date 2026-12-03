import { Module } from '@nestjs/common';
import { ConversationsModule } from '../conversations/conversations.module';
import { LiveStateService } from './live-state.service';
import { LiveGateway } from './live.gateway';

@Module({
  imports: [ConversationsModule],
  providers: [LiveGateway, LiveStateService],
})
export class LiveModule {}
