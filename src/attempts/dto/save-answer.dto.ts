import { ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMinSize, IsArray, IsInt, IsOptional, Min } from 'class-validator';

export class SaveAnswerDto {
  @ApiPropertyOptional({
    example: 1,
    minimum: 0,
    description:
      'Zero-based option index (used for SINGLE_CHOICE and TRUE_FALSE)',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  selectedOptionIndex?: number;

  @ApiPropertyOptional({
    example: [0, 2],
    type: [Number],
    description:
      'Zero-based option indices (used for MULTIPLE_CHOICE, or optionally for single-choice)',
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsInt({ each: true })
  @Min(0, { each: true })
  selectedOptionIndices?: number[];
}
