import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsNotReservedUsername, USERNAME_PATTERN } from '../../users/username';

export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

export class RegisterDto {
  @ApiProperty({ example: 'anton@example.com' })
  @IsEmail()
  @MaxLength(254)
  email: string;

  @ApiProperty({
    example: 'anton_k',
    description: 'Latin letters, digits and _, 3 to 32 characters',
  })
  @IsString()
  @Matches(USERNAME_PATTERN, {
    message: 'username must be 3 to 32 characters: latin letters, digits and _',
  })
  @IsNotReservedUsername()
  username: string;

  /** No composition rules (NIST 800-63B): length is what matters. The cap keeps hashing cheap. */
  @ApiProperty({ minLength: PASSWORD_MIN, maxLength: PASSWORD_MAX })
  @IsString()
  @MinLength(PASSWORD_MIN)
  @MaxLength(PASSWORD_MAX)
  password: string;
}
