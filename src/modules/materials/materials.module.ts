import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConversationsModule } from '../conversations/conversations.module';
import { MATERIALS_QUEUE } from './materials.constants';
import { MaterialsController } from './materials.controller';
import { MaterialsProcessor } from './materials.processor';
import { MaterialsService } from './materials.service';
import { UploadsController } from './uploads.controller';
import { UploadsService } from './uploads.service';

@Module({
  imports: [
    ConversationsModule,
    BullModule.registerQueue({ name: MATERIALS_QUEUE }),
  ],
  // Uploads first: its fixed path must win over materials/:id.
  controllers: [UploadsController, MaterialsController],
  providers: [MaterialsService, UploadsService, MaterialsProcessor],
  exports: [MaterialsService],
})
export class MaterialsModule {}
