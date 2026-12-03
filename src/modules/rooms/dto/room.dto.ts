import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsSafeText } from '../../../common/validation/safe-text';
import { USERNAME_PATTERN } from '../../users/username';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class RoomTitleDto {
  @ApiProperty({ example: 'Вечерний созвон', maxLength: 64 })
  @Transform(trim)
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  @IsSafeText()
  title: string;
}

export class InviteDto {
  @ApiProperty({ example: 'anton' })
  @IsString()
  @Matches(USERNAME_PATTERN, { message: 'username is not valid' })
  username: string;
}

export class MemberRefDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  userId: string;
}

export class SetRoleDto {
  @ApiProperty({ enum: ['ADMIN', 'MEMBER'] })
  @IsIn(['ADMIN', 'MEMBER'])
  role: 'ADMIN' | 'MEMBER';
}
