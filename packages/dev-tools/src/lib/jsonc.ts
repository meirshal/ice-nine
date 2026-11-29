/**
 * JSONC helpers for wrangler.jsonc preview-template handling.
 *
 * Wrangler configs are JSONC (JSON-with-comments). We need to:
 *   1. Parse them (preserving the rest of the file when we write back).
 *   2. Find a `// __preview_template:start ... // __preview_template:end`
 *      block where each enclosed line is a JSONC comment line
 *      (starts with `//`).
 *   3. Strip the `// ` prefixes so the captured block is real JSON we can
 *      parse, substitute placeholders into, then re-emit as a real
 *      `env.<slug>: { ... }` object.
 *
 * We use the `jsonc-parser` package's edit helpers to make the surgical
 * modification of the on-disk file (keeping comments intact).
 */
import {
  applyEdits,
  modify,
  parse as parseJsonc,
  type ParseError,
} from 'jsonc-parser';

const START_RE = /\/\/\s*__preview_template:start\b/;
const END_RE = /\/\/\s*__preview_template:end\b/;

export interface ExtractedTemplate {
  /** The parsed JSON object inside the `// __preview_template:start/end` block. */
  template: unknown;
  /** The raw inner string of the block (with leading `// ` stripped). */
  raw: string;
}

/**
 * Locate and decode the preview template comment-block from a wrangler.jsonc
 * source string. Returns null if the markers are not found.
 */
export function extractPreviewTemplate(source: string): ExtractedTemplate | null {
  const lines = source.split(/\r?\n/);
  let startIdx = -1;
  let endIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (startIdx === -1 && START_RE.test(lines[i]!)) {
      startIdx = i;
      continue;
    }
    if (startIdx !== -1 && END_RE.test(lines[i]!)) {
      endIdx = i;
      break;
    }
  }
  if (startIdx === -1 || endIdx === -1) return null;

  // Lines between the markers; strip the leading `// ` (or `//`) on each one.
  const innerLines = lines.slice(startIdx + 1, endIdx).map((line) => {
    // Remove leading whitespace + // + optional space.
    return line.replace(/^(\s*)\/\/\s?/, '$1');
  });
  const raw = innerLines.join('\n');

  // The contents may have leading commas / be a partial object. We expect the
  // template author to write a *complete* JSON object inside the block, so:
  const errors: ParseError[] = [];
  const template = parseJsonc(raw, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    throw new Error(
      `Failed to parse preview template JSON: ${errors
        .map((e) => `${e.error}@${e.offset}`)
        .join(', ')}`,
    );
  }
  return { template, raw };
}

/**
 * Recursively substitute `{{KEY}}` placeholders in a JSON-like structure.
 * Throws if a placeholder is referenced but not present in `vars`.
 */
export function substitutePlaceholders<T>(input: T, vars: Record<string, string>): T {
  if (typeof input === 'string') {
    return input.replace(/\{\{\s*([A-Z0-9_]+)\s*\}\}/g, (_match, key) => {
      const value = vars[key];
      if (value === undefined) {
        throw new Error(`Missing substitution for placeholder {{${key}}}`);
      }
      return value;
    }) as unknown as T;
  }
  if (Array.isArray(input)) {
    return input.map((item) => substitutePlaceholders(item, vars)) as unknown as T;
  }
  if (input && typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      out[k] = substitutePlaceholders(v, vars);
    }
    return out as unknown as T;
  }
  return input;
}

/**
 * Insert (or replace) `env.<slug>` in a wrangler.jsonc source string,
 * preserving comments and formatting elsewhere.
 */
export function setEnvBlock(
  source: string,
  slug: string,
  block: unknown,
): string {
  const edits = modify(source, ['env', slug], block, {
    formattingOptions: { tabSize: 2, insertSpaces: true, eol: '\n' },
  });
  return applyEdits(source, edits);
}
