import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
} from 'class-validator';
import { IsSafeText } from '../../../common/validation/safe-text';
import { MAX_URL_LENGTH } from '../materials.constants';

export class AddLinkDto {
  @ApiProperty({ example: 'https://example.com/article' })
  @IsString()
  @MinLength(1)
  @MaxLength(MAX_URL_LENGTH)
  url: string;
}

export class ListMaterialsQuery {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'The last id of the previous page',
  })
  @IsOptional()
  @IsUUID()
  before?: string;

  @ApiPropertyOptional({
    description: 'Search in file names, link titles and addresses',
  })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  @IsSafeText()
  q?: string;
}
