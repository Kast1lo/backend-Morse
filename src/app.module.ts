import { Module } from '@nestjs/common';
import { CoreModule } from './core/core.module';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';

@Module({
  imports: [
    CoreModule,
    // Feature modules from src/modules.
    UsersModule,
    AuthModule,
  ],
})
export class AppModule {}
