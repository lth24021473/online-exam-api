import { Transform } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { QuestionType } from '@prisma/client';
import {
  IsSafeRichContent,
  normalizeRichContent,
  OPTION_CONTENT_MAX_LENGTH,
  QUESTION_CONTENT_MAX_LENGTH,
} from '../rich-content.util';

export class CreateQuestionDto {
  @ApiPropertyOptional({
    enum: QuestionType,
    default: QuestionType.SINGLE_CHOICE,
    description: 'Question type: SINGLE_CHOICE, MULTIPLE_CHOICE, or TRUE_FALSE',
  })
  @IsOptional()
  @IsEnum(QuestionType)
  type?: QuestionType;

  @ApiProperty({
    example:
      'Giải phương trình $x^2 - 5x + 6 = 0$ hoặc phân tích đoạn code:\n```ts\nconst sum = (a: number, b: number) => a + b;\n```',
    description:
      'Question content supporting Markdown, KaTeX LaTeX ($...$, $$...$$), and fenced code blocks',
    maxLength: QUESTION_CONTENT_MAX_LENGTH,
  })
  @Transform(({ value }) => normalizeRichContent(value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(QUESTION_CONTENT_MAX_LENGTH)
  @IsSafeRichContent()
  content: string;

  @ApiProperty({
    example: ['$x = 2$ hoặc $x = 3$', '$x = -2$', '`O(n log n)`', '4'],
    description:
      'At least 2 options (exactly 2 for TRUE_FALSE); each option supports Markdown, KaTeX LaTeX, and code snippets',
    type: [String],
  })
  @Transform(({ value }: { value: unknown }) =>
    Array.isArray(value)
      ? value.map((option: unknown) => normalizeRichContent(option))
      : value,
  )
  @IsArray()
  @ArrayMinSize(2)
  @IsString({ each: true })
  @IsNotEmpty({ each: true })
  @MaxLength(OPTION_CONTENT_MAX_LENGTH, { each: true })
  @IsSafeRichContent({ each: true })
  options: string[];

  @ApiPropertyOptional({
    example: 1,
    description:
      '0-based index of the correct option (used for SINGLE_CHOICE and TRUE_FALSE)',
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  correctOptionIndex?: number;

  @ApiPropertyOptional({
    example: [0, 2],
    description:
      '0-based indices of all correct options (used for MULTIPLE_CHOICE, or optionally for single-choice)',
    type: [Number],
  })
  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @IsInt({ each: true })
  @Min(0, { each: true })
  correctOptionIndices?: number[];

  @ApiProperty({ example: 1, description: 'Display order position (>= 1)' })
  @IsInt()
  @Min(1)
  position: number;
}
