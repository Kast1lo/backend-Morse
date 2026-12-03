import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches } from 'class-validator';

export class SearchUsersDto {
  /** Start of a username. At least 3 characters, so the directory cannot be listed letter by letter. */
  @ApiProperty({ example: 'ant' })
  @IsString()
  @Matches(/^[A-Za-z0-9_]{3,32}$/, {
    message: 'q must be 3 to 32 characters: latin letters, digits and _',
  })
  q: string;
}
