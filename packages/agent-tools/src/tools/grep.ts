import { z } from 'zod';
import type { Workspace } from '@cloudflare/shell';
import { safeExecute } from '../shared/safe-execute';
import { defineStructuredTool } from '../shared/define-structured-tool';

const HEAD_LIMIT = 200;

const params = z.object({
  pattern: z.string(),
  path: z.string().optional(),
  glob: z.string().optional(),
  '-i': z.boolean().optional(),
  '-n': z.boolean().optional(),
  output_mode: z.enum(['content', 'files_with_matches', 'count']).optional(),
});

export function grepTool(workspace: Workspace) {
  return defineStructuredTool({
    name: 'Grep',
    description:
      'Search workspace file contents for a regex pattern. output_mode controls the shape: "files_with_matches" (default), "content", or "count".',
    parameters: params,
    execute: (args) =>
      safeExecute(async () => {
        const mode = args.output_mode ?? 'files_with_matches';
        const flags = args['-i'] ? 'gi' : 'g';
        const re = new RegExp(args.pattern, flags);
        const includeLineNums = !!args['-n'];

        // Choose candidate files.
        const candidateGlob = args.glob
          ? args.path
            ? `${args.path.replace(/\/$/, '')}/${args.glob}`
            : args.glob
          : args.path
            ? `${args.path.replace(/\/$/, '')}/**/*`
            : '**/*';
        const rawPaths = await workspace.glob(candidateGlob);
        // workspace.glob returns FileInfo[] in production; the mock returns
        // string[]. Normalise to a string[] of paths here so the rest of the
        // body can treat them uniformly.
        const paths: string[] = (rawPaths as unknown as Array<string | { path: string }>).map(
          (entry) => (typeof entry === 'string' ? entry : entry.path),
        );

        if (mode === 'files_with_matches') {
          const files: string[] = [];
          for (const p of paths) {
            if (files.length >= HEAD_LIMIT) break;
            const content = await workspace.readFile(p);
            if (content && re.test(content)) files.push(p);
          }
          return { files };
        }

        if (mode === 'count') {
          const counts: Record<string, number> = {};
          for (const p of paths) {
            if (Object.keys(counts).length >= HEAD_LIMIT) break;
            const content = await workspace.readFile(p);
            if (!content) continue;
            const matchCount = (content.match(re) ?? []).length;
            if (matchCount > 0) counts[p] = matchCount;
          }
          return { counts };
        }

        // content mode
        const matches: Array<{ file: string; line: number; text: string }> = [];
        for (const p of paths) {
          if (matches.length >= HEAD_LIMIT) break;
          const content = await workspace.readFile(p);
          if (!content) continue;
          const lines = content.split('\n');
          for (let i = 0; i < lines.length; i += 1) {
            if (matches.length >= HEAD_LIMIT) break;
            const lineRe = new RegExp(args.pattern, args['-i'] ? 'i' : '');
            if (lineRe.test(lines[i]!)) {
              matches.push({ file: p, line: includeLineNums ? i + 1 : i + 1, text: lines[i]! });
            }
          }
        }
        return { matches };
      }),
  });
}
