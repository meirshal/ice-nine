import { z } from 'zod';
import { safeExecute } from '../shared/safe-execute';
import { defineStructuredTool } from '../shared/define-structured-tool';

const DESCRIPTION = `Use this tool when you need to ask the user questions during execution. This allows you to:
1. Gather user preferences or requirements
2. Clarify ambiguous instructions
3. Get decisions on implementation choices as you work
4. Offer choices to the user about what direction to take.

Usage notes:
- Users will always be able to select "Other" to provide custom text input
- Use multiSelect: true to allow multiple answers to be selected for a question
- If you recommend a specific option, make that the first option in the list and add "(Recommended)" at the end of the label
- Use the optional \`preview\` field on options when presenting concrete artifacts that users need to visually compare (ASCII mockups, code snippets, diagram variations, configuration examples). Multi-line text with newlines is supported. When any option has a preview, the UI switches to a side-by-side layout. Do not use previews for simple preference questions. Only single-select questions support previews.

After calling this tool, stop and wait for the user to respond — do not produce a final answer in the same turn.`;

const optionSchema = z.object({
  label: z.string().min(1).max(40),
  description: z.string(),
  preview: z.string().optional(),
});

const questionSchema = z.object({
  question: z.string(),
  header: z.string().max(12),
  multiSelect: z.boolean(),
  options: z.array(optionSchema).min(2).max(4),
});

export function askUserQuestionTool() {
  return defineStructuredTool({
    name: 'AskUserQuestion',
    description: DESCRIPTION,
    parameters: z.object({
      questions: z.array(questionSchema).min(1).max(4),
    }),
    execute: ({ questions }) =>
      safeExecute(async () => ({ questions })),
  });
}
