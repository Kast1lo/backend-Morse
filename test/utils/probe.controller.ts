import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { Public } from '@nestjs/authentication';
import { IsInt, IsString, Max, MaxLength, Min } from 'class-validator';

export class ProbeDto {
  @IsString()
  @MaxLength(32)
  name: string;

  @IsInt()
  @Min(0)
  @Max(100)
  age: number;
}

/** Test-only endpoints used to check how the global HTTP setup treats input and errors. */
@Public()
@Controller('probe')
export class ProbeController {
  @Post('echo')
  echo(@Body() dto: ProbeDto) {
    return { dto, isProbeDto: dto instanceof ProbeDto, keys: Object.keys(dto) };
  }

  @Post('raw')
  raw(@Body() body: unknown) {
    return { type: typeof body };
  }

  @Get('query')
  query(@Query() query: Record<string, unknown>) {
    return {
      query,
      types: Object.fromEntries(
        Object.entries(query).map(([k, v]) => [k, typeof v]),
      ),
    };
  }

  @Get('crash')
  crash(): never {
    throw new Error(
      'db password=secret-password at /srv/morse/src/secret.ts:42',
    );
  }
}
