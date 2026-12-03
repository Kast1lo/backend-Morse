import { Module } from '@nestjs/common';
import { CoreModule } from './core/core.module';

@Module({
  imports: [
    CoreModule,
    // Feature modules from src/modules go here (auth, users, rooms...).
  ],
})
export class AppModule {}
