import { Module } from '@nestjs/common';
import { ConversationEvents } from './conversation-events';
import { ConversationsController } from './conversations.controller';
import { ConversationsService } from './conversations.service';

@Module({
  controllers: [ConversationsController],
  providers: [ConversationsService, ConversationEvents],
  exports: [ConversationsService, ConversationEvents],
})
export class ConversationsModule {}
