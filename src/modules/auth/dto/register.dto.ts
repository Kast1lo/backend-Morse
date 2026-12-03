import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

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
  @Matches(/^[A-Za-z0-9_]{3,32}$/, {
    message: 'username must be 3 to 32 characters: latin letters, digits and _',
  })
  username: string;

  /** No composition rules (NIST 800-63B): length is what matters. The cap keeps hashing cheap. */
  @ApiProperty({ minLength: PASSWORD_MIN, maxLength: PASSWORD_MAX })
  @IsString()
  @MinLength(PASSWORD_MIN)
  @MaxLength(PASSWORD_MAX)
  password: string;
}
