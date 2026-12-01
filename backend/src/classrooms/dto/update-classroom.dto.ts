import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
} from 'class-validator';

export class UpdateClassroomDto {
  @ApiPropertyOptional({ example: 'Lớp 10A1 - Nâng cao', maxLength: 100 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(100)
  name?: string;

  @ApiPropertyOptional({ example: 'Lớp ôn thi học kỳ', maxLength: 300 })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsOptional()
  @MaxLength(300)
  description?: string | null;

  @ApiPropertyOptional({
    example: 'newpass123',
    description: 'Mật khẩu lớp mới (sẽ được mã hóa bcrypt)',
    maxLength: 50,
  })
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @IsOptional()
  @MaxLength(50)
  password?: string;

  @ApiPropertyOptional({
    example: true,
    description: 'Bật/tắt chế độ giáo viên duyệt thành viên khi tham gia lớp',
  })
  @IsBoolean()
  @IsOptional()
  requireApproval?: boolean;
}
