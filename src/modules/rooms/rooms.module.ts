import { Module } from '@nestjs/common';
import { ConversationsModule } from '../conversations/conversations.module';
import { MaterialsModule } from '../materials/materials.module';
import { RoomsController } from './rooms.controller';
import { RoomsService } from './rooms.service';

@Module({
  imports: [ConversationsModule, MaterialsModule],
  controllers: [RoomsController],
  providers: [RoomsService],
  exports: [RoomsService],
})
export class RoomsModule {}
