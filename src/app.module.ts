import { Module } from '@nestjs/common';
import { CoreModule } from './core/core.module';
import { AuthModule } from './modules/auth/auth.module';
import { ConversationsModule } from './modules/conversations/conversations.module';
import { LiveModule } from './modules/live/live.module';
import { MaterialsModule } from './modules/materials/materials.module';
import { RoomsModule } from './modules/rooms/rooms.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    CoreModule,
    // Feature modules from src/modules.
    UsersModule,
    AuthModule,
    ConversationsModule,
    RoomsModule,
    MaterialsModule,
    LiveModule,
  ],
})
export class AppModule {}
