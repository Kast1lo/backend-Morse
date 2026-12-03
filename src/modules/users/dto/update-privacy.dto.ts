import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsEnum, IsOptional } from 'class-validator';
import { MessagePolicy } from '../../../generated/prisma/client';

export class UpdatePrivacyDto {
  @ApiPropertyOptional({
    description: 'Appear in search and on direct profile lookup',
  })
  @IsOptional()
  @IsBoolean()
  discoverable?: boolean;

  @ApiPropertyOptional({ description: 'Others see when you are online' })
  @IsOptional()
  @IsBoolean()
  showOnlineStatus?: boolean;

  @ApiPropertyOptional({ enum: MessagePolicy })
  @IsOptional()
  @IsEnum(MessagePolicy)
  whoCanMessage?: MessagePolicy;
}
