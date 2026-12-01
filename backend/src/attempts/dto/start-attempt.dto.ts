import { Transform } from 'class-transformer';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { ApiPropertyOptional } from '@nestjs/swagger';

export class StartAttemptDto {
  @ApiPropertyOptional({
    example: 'MATH-2026',
    maxLength: 50,
    description: 'Access code required if the exam is protected by an access code',
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsOptional()
  @IsString()
  @MaxLength(50)
  accessCode?: string;
}
