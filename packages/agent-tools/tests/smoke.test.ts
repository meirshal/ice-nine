import { describe, it, expect } from 'vitest';

describe('@ice-nine/agent-tools', () => {
  it('package loads without errors', async () => {
    const mod = await import('../src/index');
    expect(mod).toBeDefined();
  });
});
