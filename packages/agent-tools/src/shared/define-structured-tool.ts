import { defineTool, type ToolDefinition, type ToolParameters } from '@flue/runtime';
import { z } from 'zod';

/**
 * Wrapper around Flue's `defineTool` that lets tool authors write zod schemas
 * and return structured values. It bridges two impedance mismatches with
 * Flue 0.9.2's `ToolDefinition`:
 *
 * 1. **The wire format is JSON Schema, not zod.** `ToolParameters` is
 *    `TSchema | Record<string, unknown>` — a raw JSON-Schema-compatible
 *    object (TypeBox schemas are plain JSON Schema at runtime). A zod schema
 *    passed directly type-checks against `Record<string, unknown>` but
 *    serializes to an empty `{"type":"object","properties":{}}` on the wire,
 *    so the LLM never sees the real parameter shape and improvises argument
 *    structures. We convert the zod schema to JSON Schema here.
 *
 * 2. **`execute` must return a string.** The result is what the LLM reads as
 *    the tool output, so structured results are JSON-stringified at the
 *    boundary.
 *
 * Because the runtime no longer sees the zod schema, arguments are validated
 * here before `execute` runs. Invalid arguments return a structured
 * `{ error }` envelope (the LLM reads it and self-corrects on retry) instead
 * of crashing the turn.
 */
export function defineStructuredTool<TSchema extends z.ZodTypeAny, TResult>(spec: {
  name: string;
  description: string;
  parameters: TSchema;
  execute: (args: z.infer<TSchema>, signal?: AbortSignal) => Promise<TResult>;
}): ToolDefinition<ToolParameters> {
  // Zod 4 converts natively (`zod-to-json-schema` predates Zod 4 and emits an
  // EMPTY schema for v4 types — exactly failure mode 1 above). `io: 'input'`
  // describes what the LLM must send (defaults stay optional); `reused:
  // 'inline'` avoids $refs, which some providers reject.
  const jsonSchema = z.toJSONSchema(spec.parameters, {
    target: 'draft-7',
    io: 'input',
    reused: 'inline',
    unrepresentable: 'any',
  }) as Record<string, unknown>;
  // Anthropic's input_schema is a bare JSON Schema object; the meta key is noise.
  delete jsonSchema.$schema;

  return defineTool({
    name: spec.name,
    description: spec.description,
    parameters: jsonSchema,
    execute: async (args, signal) => {
      const parsed = spec.parameters.safeParse(args);
      if (!parsed.success) {
        const issues = parsed.error.issues
          .map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`)
          .join('; ');
        return JSON.stringify({
          error: `Invalid arguments for ${spec.name}: ${issues}`,
        });
      }
      return JSON.stringify(await spec.execute(parsed.data, signal));
    },
  });
}
