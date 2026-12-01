import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateQuestionDto } from './dto/create-question.dto';
import { UpdateQuestionDto } from './dto/update-question.dto';
import {
  isSafeRichContent,
  normalizeRichContent,
  OPTION_CONTENT_MAX_LENGTH,
  QUESTION_CONTENT_MAX_LENGTH,
} from './rich-content.util';

describe('TASK-10: Rich Content (Markdown, KaTeX LaTeX & Code Blocks)', () => {
  describe('normalizeRichContent', () => {
    it('normalizes CRLF and CR line endings to LF while preserving code indentation', () => {
      const raw = '  ```python\r\ndef fib(n):\r\n    if n <= 1:\r\n        return n\r\n    return fib(n-1) + fib(n-2)\r\n```  \r\n';
      const normalized = normalizeRichContent(raw);

      expect(normalized).toBe(
        '```python\ndef fib(n):\n    if n <= 1:\n        return n\n    return fib(n-1) + fib(n-2)\n```',
      );
    });

    it('returns non-string values unchanged', () => {
      expect(normalizeRichContent(123)).toBe(123);
      expect(normalizeRichContent(null)).toBeNull();
      expect(normalizeRichContent(undefined)).toBeUndefined();
    });
  });

  describe('isSafeRichContent', () => {
    it.each([
      'Tính giá trị biểu thức $E = mc^2$ và $\\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$.',
      'Xét bất đẳng thức $x < y$ và $y > 0$ khi $a \\le b$.',
      'Tính tích phân:\n$$\n\\int_0^{\\infty} e^{-x^2} \\, dx = \\frac{\\sqrt{\\pi}}{2}\n$$',
      'Đoạn code C++ sau in ra gì?\n```cpp\n#include <iostream>\n#include <vector>\nint main() { std::vector<int> v{1, 2}; }\n```',
      'Đoạn HTML nào hợp lệ?\n```html\n<script>console.log("hello")</script>\n<iframe src="https://example.com"></iframe>\n```',
      'Thẻ `<script>` và kiểu `Array<string>` có ý nghĩa gì?',
      '~~~ts\nconst fn = <T>(x: T): T => x;\n~~~',
      'Giá sản phẩm là $100, giảm 10% còn $90.',
    ])('allows valid Markdown, KaTeX LaTeX, and code content: %s', (input) => {
      expect(isSafeRichContent(input)).toBe(true);
    });

    it.each([
      '<script>alert("xss")</script>',
      'Câu hỏi <SCRIPT src="https://evil.com/x.js"></SCRIPT>',
      '<iframe src="https://evil.com"></iframe>',
      '<object data="evil.swf"></object>',
      '<embed src="evil.swf">',
      '<img src="x" onerror="alert(1)">',
      '<svg onload=alert(1)>',
      'Nhấn vào [đây](javascript:alert(1))',
      'Link [click](data:text/html,<script>alert(1)</script>)',
      '<a href="vbscript:msgbox(1)">click</a>',
    ])('rejects disallowed HTML/XSS outside code blocks: %s', (input) => {
      expect(isSafeRichContent(input)).toBe(false);
    });
  });

  describe('CreateQuestionDto & UpdateQuestionDto validation', () => {
    it('accepts Markdown, inline/block LaTeX, and fenced code blocks in content and options', async () => {
      const dto = plainToInstance(CreateQuestionDto, {
        content:
          'Cho hàm số $f(x) = x^2$ và đoạn code:\r\n```ts\r\nconst f = (x: number) => x * x;\r\n```\r\nTính $$\\int_0^3 f(x)\\,dx$$',
        options: [
          '$9$',
          '```ts\nreturn 9;\n```',
          '$\\frac{27}{2}$',
          '`O(1)`',
        ],
        correctOptionIndex: 0,
        position: 1,
      });

      const errors = await validate(dto);
      expect(errors).toHaveLength(0);
      expect(dto.content).not.toContain('\r');
      expect(dto.content).toContain('$$\\int_0^3 f(x)\\,dx$$');
      expect(dto.options[1]).toBe('```ts\nreturn 9;\n```');
    });

    it('rejects script injection in question content', async () => {
      const dto = plainToInstance(CreateQuestionDto, {
        content: 'Câu hỏi <script>alert(1)</script>',
        options: ['A', 'B'],
        correctOptionIndex: 0,
        position: 1,
      });

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors[0].property).toBe('content');
    });

    it('rejects script injection in option content', async () => {
      const dto = plainToInstance(CreateQuestionDto, {
        content: 'Chọn đáp án đúng',
        options: ['$x = 1$', '<img src=x onerror=alert(1)>'],
        correctOptionIndex: 0,
        position: 1,
      });

      const errors = await validate(dto);
      expect(errors.length).toBeGreaterThan(0);
      expect(errors[0].property).toBe('options');
    });

    it('enforces max length for question content and option content', async () => {
      const dto = plainToInstance(CreateQuestionDto, {
        content: 'a'.repeat(QUESTION_CONTENT_MAX_LENGTH + 1),
        options: ['b'.repeat(OPTION_CONTENT_MAX_LENGTH + 1), 'ok'],
        correctOptionIndex: 0,
        position: 1,
      });

      const errors = await validate(dto);
      const props = errors.map((e) => e.property);
      expect(props).toContain('content');
      expect(props).toContain('options');
    });

    it('inherits rich content normalization and validation in UpdateQuestionDto', async () => {
      const validUpdate = plainToInstance(UpdateQuestionDto, {
        content: 'Cập nhật công thức:\r\n$$a^2 + b^2 = c^2$$',
      });
      expect(await validate(validUpdate)).toHaveLength(0);
      expect(validUpdate.content).toBe('Cập nhật công thức:\n$$a^2 + b^2 = c^2$$');

      const invalidUpdate = plainToInstance(UpdateQuestionDto, {
        content: 'Cập nhật <iframe src="https://evil.example"></iframe>',
      });
      const errors = await validate(invalidUpdate);
      expect(errors.length).toBeGreaterThan(0);
    });
  });
});
