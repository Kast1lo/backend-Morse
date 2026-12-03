import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';
import { USERNAME_PATTERN } from '../../users/username';

export class OpenDirectDto {
  @ApiProperty({ example: 'anton' })
  @IsString()
  @Matches(USERNAME_PATTERN, { message: 'username is not valid' })
  username: string;
}
