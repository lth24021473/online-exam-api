import {
  registerDecorator,
  ValidationOptions,
  ValidationArguments,
} from 'class-validator';

export const QUESTION_CONTENT_MAX_LENGTH = 10_000;
export const OPTION_CONTENT_MAX_LENGTH = 2_000;

/**
 * Normalizes line endings to LF (`\n`) and trims outer whitespace
 * while preserving internal indentation (e.g. inside fenced code blocks
 * and multi-line LaTeX equations).
 */
export function normalizeRichContent(value: unknown): unknown {
  if (typeof value !== 'string') {
    return value;
  }
  return value.replace(/\r\n?/g, '\n').trim();
}

/**
 * Strips fenced code blocks (```...``` or ~~~...~~~) and inline code spans (`...`)
 * so that XSS/raw-HTML checks only inspect rendered prose/Markdown and never
 * reject legitimate code examples (such as HTML `<script>` or C++ `#include <iostream>`).
 */
function stripCodeSegments(markdown: string): string {
  // 1. Remove fenced code blocks (``` or ~~~, supporting 3+ fence chars)
  const withoutFences = markdown.replace(
    /(^|\n)[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:\n[ \t]*\2[ \t]*(?=\n|$)|$)/g,
    '$1',
  );

  // 2. Remove inline code spans (`...`, ``...``, etc.)
  return withoutFences.replace(/(`+)([\s\S]*?)\1/g, '');
}

const DISALLOWED_HTML_TAG_PATTERN =
  /<\s*\/?\s*(script|iframe|object|embed|style|base|meta|link|form)\b/i;

const DISALLOWED_EVENT_HANDLER_PATTERN =
  /<[a-z][^>]*\s+on[a-z]+\s*=/i;

const DISALLOWED_PROTOCOL_PATTERN =
  /(?:\]\(\s*|\b(?:href|src|action)\s*=\s*['"]?\s*)(?:(?:javascript|vbscript)\s*:|data\s*:\s*text\/html\b)/i;

/**
 * Returns true if the Markdown/LaTeX content does not contain unsafe raw HTML
 * or script injection vectors outside of Markdown code blocks/spans.
 */
export function isSafeRichContent(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false;
  }

  const proseOnly = stripCodeSegments(value);

  if (DISALLOWED_HTML_TAG_PATTERN.test(proseOnly)) {
    return false;
  }

  if (DISALLOWED_EVENT_HANDLER_PATTERN.test(proseOnly)) {
    return false;
  }

  if (DISALLOWED_PROTOCOL_PATTERN.test(proseOnly)) {
    return false;
  }

  return true;
}

/**
 * Validates that a string field supporting Markdown, KaTeX LaTeX (`$...$`, `$$...$$`),
 * and fenced code blocks does not contain raw script/HTML injection outside code blocks.
 */
export function IsSafeRichContent(validationOptions?: ValidationOptions) {
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isSafeRichContent',
      target: object.constructor,
      propertyName,
      options: {
        message:
          '$property contains disallowed HTML or script injection outside code blocks',
        ...validationOptions,
      },
      validator: {
        validate(value: unknown): boolean {
          return isSafeRichContent(value);
        },
        defaultMessage(args: ValidationArguments): string {
          return `${args.property} contains disallowed HTML or script injection outside code blocks`;
        },
      },
    });
  };
}
