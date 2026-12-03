import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { IsSafeText, trimToNull } from '../../../common/validation/safe-text';
import { IsNotReservedUsername, USERNAME_PATTERN } from '../username';

/** Every field is optional; send null or "" to clear displayName or bio. */
export class UpdateProfileDto {
  @ApiPropertyOptional({ example: 'anton_k' })
  @IsOptional()
  @IsString()
  @Matches(USERNAME_PATTERN, {
    message: 'username must be 3 to 32 characters: latin letters, digits and _',
  })
  @IsNotReservedUsername()
  username?: string;

  @ApiPropertyOptional({ example: 'Антон', nullable: true, maxLength: 64 })
  @Transform(trimToNull)
  @IsOptional()
  @IsString()
  @MaxLength(64)
  @IsSafeText()
  displayName?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 280 })
  @Transform(trimToNull)
  @IsOptional()
  @IsString()
  @MaxLength(280)
  @IsSafeText({ multiline: true })
  bio?: string | null;
}
