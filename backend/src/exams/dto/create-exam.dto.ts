import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class CreateExamDto {
  @ApiProperty({ example: 'Kiem tra Toan lop 10', maxLength: 200 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title: string;

  @ApiPropertyOptional({ example: 'De kiem tra giua ky' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsOptional()
  description?: string;

  @ApiPropertyOptional({ example: 'Hoc sinh lam bai doc lap' })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsOptional()
  instructions?: string;

  @ApiProperty({ example: 45, description: 'Duration in minutes, min 1' })
  @IsInt()
  @Min(1)
  durationMinutes: number;

  @ApiPropertyOptional({ example: '2026-10-20T08:00:00.000Z' })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsDateString()
  opensAt?: string | null;

  @ApiPropertyOptional({ example: '2026-10-20T17:00:00.000Z' })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsDateString()
  closesAt?: string | null;

  @ApiPropertyOptional({ example: 1, default: 1 })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxAttempts?: number;

  @ApiPropertyOptional({
    example: 'MATH-2026',
    maxLength: 50,
    description: 'Optional access code required for students to start the exam',
  })
  @Transform(({ value }) => {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  @MaxLength(50)
  accessCode?: string | null;

  @ApiPropertyOptional({ example: true, default: true, description: 'Enable proctoring' })
  @IsOptional()
  @IsBoolean()
  enableProctoring?: boolean;

  @ApiPropertyOptional({ example: 3, default: 3, description: 'Max violations before auto-submit' })
  @IsOptional()
  @IsInt()
  @Min(1)
  maxViolations?: number;

  @ApiPropertyOptional({
    example: '507f1f77bcf86cd799439011',
    description: 'Classroom ID if the exam belongs to a class (pass null on update to unassign)',
    nullable: true,
  })
  @Transform(({ value }) => {
    if (value === null) return null;
    if (typeof value === 'string') {
      const trimmed = value.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    return value;
  })
  @IsOptional()
  @ValidateIf((_, value) => value !== null && value !== undefined)
  @IsString()
  classroomId?: string | null;
}
