import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MulterModule } from '@nestjs/platform-express';
import type { EnvironmentVariables } from '../../core/config/env.validation';
import { MaterialsModule } from '../materials/materials.module';
import { AvatarService } from './avatar/avatar.service';
import { AvatarsController } from './avatar/avatars.controller';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';

@Module({
  imports: [
    MaterialsModule,
    // Uploads stay in memory (no temp files) and are cut off at the limit while streaming.
    MulterModule.registerAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<EnvironmentVariables, true>) => ({
        limits: {
          fileSize: config.get('AVATAR_MAX_BYTES', { infer: true }),
          files: 1,
          fields: 0,
          parts: 1,
          headerPairs: 20,
        },
      }),
    }),
  ],
  controllers: [UsersController, AvatarsController],
  providers: [UsersService, AvatarService],
  exports: [UsersService],
})
export class UsersModule {}
