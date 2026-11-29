/**
 * Golden-fixture integrity tests. Keystone: the expected validator
 * warnings must be EXACTLY what validateJobs computes from the expected jobs
 * — wording drift regenerates via scripts/build-eval-fixtures.mjs, never by
 * hand-editing JSON.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import * as v from 'valibot';
import { normalizeEpisodeInput } from '@ice-nine/feedback';
import { AgentExtractionSchema, gapKeysOf } from '../src/lib/extraction-schema';
import { validateJobs, type Catalog } from '../src/lib/catalog-validator';

const DIR = join(__dirname, '..', 'eval-fixtures');

function fixture(name: string) {
  return JSON.parse(readFileSync(join(DIR, name), 'utf8')) as {
    agentName: string;
    name: string;
    items: Array<{ input: unknown; expected: never; scoringMode: string }>;
  };
}

describe('eval fixtures', () => {
  it('every fixture item normalizes as a v2 EpisodeInput', () => {
    for (const file of readdirSync(DIR).filter((f) => f.endsWith('.json'))) {
      const fx = fixture(file);
      expect(fx.items.length, file).toBeGreaterThan(0);
      for (const item of fx.items) {
        expect(() => normalizeEpisodeInput(item.input), file).not.toThrow();
      }
    }
  });

  it('order-extraction expected jobs satisfy the agent schema', () => {
    const expected = fixture('order-extraction-golden.json').items[0]!.expected as {
      jobs: unknown;
      gapKeys: string[];
      quotable: boolean;
    };
    const parsed = v.safeParse(AgentExtractionSchema, {
      jobs: expected.jobs,
      gaps: [],
      quotable: expected.quotable,
      summary: 'x',
    });
    expect(parsed.success).toBe(true);
  });

  it('expected warnings are EXACTLY what the validator computes from expected jobs', () => {
    const catalog: Catalog = JSON.parse(
      readFileSync(join(__dirname, '..', 'fixtures', 'catalog.json'), 'utf8'),
    );
    const expected = fixture('order-extraction-golden.json').items[0]!.expected as {
      jobs: Parameters<typeof validateJobs>[0];
      warnings: unknown;
    };
    expect(validateJobs(expected.jobs, catalog)).toEqual(expected.warnings);
  });

  it('expected gapKeys match gapKeysOf over the canonical gaps', () => {
    const expected = fixture('order-extraction-golden.json').items[0]!.expected as {
      gapKeys: string[];
    };
    expect(expected.gapKeys).toEqual(
      gapKeysOf([
        { field: 'artwork', jobIds: ['J3'], severity: 'blocking', reason: 'x' },
        { field: 'paper', jobIds: ['J7'], severity: 'important', reason: 'x' },
      ]),
    );
    const gapsOnly = fixture('order-extraction-gaps-golden.json').items[0]!.expected as {
      gapKeys: string[];
    };
    expect(gapsOnly.gapKeys).toEqual(expected.gapKeys);
  });

  it('workspace seeds respect the per-file cap and carry the full doc set', () => {
    for (const file of readdirSync(DIR).filter((f) => f.startsWith('order-extraction'))) {
      const seed = (fixture(file).items[0]!.input as {
        workspaceSeed: { files: Record<string, { text?: string; base64?: string }> };
      }).workspaceSeed;
      expect(Object.keys(seed.files).sort()).toEqual([
        '/catalog.json',
        '/order-email.md',
        '/order.extracted.txt',
        '/order.pdf',
        '/stock-list.md',
      ]);
      for (const [path, f] of Object.entries(seed.files)) {
        const bytes =
          f.text !== undefined ? Buffer.byteLength(f.text) : Buffer.from(f.base64!, 'base64').length;
        expect(bytes, path).toBeLessThan(65536);
      }
    }
  });

  it('the chat episode history is a real tool-using turn ending in an assistant summary', () => {
    const input = fixture('chat-grounded-print-rfq-golden.json').items[0]!.input as {
      history: Array<{ role: string }>;
      trigger: { text: string };
    };
    expect(input.history.map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'toolResult',
      'assistant',
      'toolResult',
      'assistant',
    ]);
    expect(input.trigger.text).toContain('soft-touch laminate');
  });
});
