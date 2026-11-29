import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logger, registerLogSink } from '../src';

describe('log sink', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  it('console output stays byte-identical (still called) and sink receives flattened record', () => {
    const events: unknown[][] = [];
    registerLogSink((...args) => events.push(args));
    logger.info('hello', { data: { a: 1, nested: { b: 2 } } });
    expect(console.log).toHaveBeenCalledTimes(1); // console behavior unchanged
    expect(events).toEqual([['info', 'hello', { a: 1, nested: '{"b":2}' }]]);
  });

  it('flattens errors', () => {
    const events: unknown[][] = [];
    registerLogSink((...args) => events.push(args));
    logger.error('bad', { error: new Error('why') });
    const [, , attrs] = events[0] as [string, string, Record<string, unknown>];
    expect(attrs['error.name']).toBe('Error');
    expect(attrs['error.message']).toBe('why');
  });

  it('a throwing sink never breaks logging', () => {
    registerLogSink(() => {
      throw new Error('sink bug');
    });
    expect(() => logger.info('safe')).not.toThrow();
  });
});
