import { describe, it, expect } from 'vitest';
import { askUserQuestionTool } from '../../src/tools/ask-user-question';

async function call(tool: ReturnType<typeof askUserQuestionTool>, args: Record<string, unknown>) {
  return JSON.parse(await tool.execute!(args, undefined as never));
}

describe('askUserQuestionTool', () => {
  it('returns the questions payload back as the tool result', async () => {
    const questions = [
      {
        question: 'Which one?',
        header: 'Pick',
        multiSelect: false,
        options: [
          { label: 'A', description: 'first' },
          { label: 'B', description: 'second' },
        ],
      },
    ];
    const result = await call(askUserQuestionTool(), { questions });
    expect(result).toEqual({ questions });
  });

  it('has a parameters schema', () => {
    const tool = askUserQuestionTool();
    expect(tool.parameters).toBeDefined();
  });
});
