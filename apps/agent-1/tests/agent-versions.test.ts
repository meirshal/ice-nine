import { describe, expect, it } from 'vitest';
import versions from '../src/generated/agent-versions.json';

describe('agent-versions.json', () => {
  it('has a 12-hex hash for every agent and workflow source file', () => {
    expect(versions).toMatchObject({
      chat: expect.stringMatching(/^[0-9a-f]{12}$/),
      'periodic-summary': expect.stringMatching(/^[0-9a-f]{12}$/),
    });
  });
});
