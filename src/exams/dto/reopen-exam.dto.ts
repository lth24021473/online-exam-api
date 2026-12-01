import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsDateString, IsOptional, ValidateIf } from 'class-validator';

export class ReopenExamDto {
  @ApiPropertyOptional({
    example: '2026-10-21T17:00:00.000Z',
    description: 'Optional new closing time when reopening',
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsDateString()
  closesAt?: string | null;
}
