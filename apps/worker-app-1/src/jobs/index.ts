/**
 * Job registry -- single source of truth for which handlers exist.
 *
 * The queue handler in `../index.ts` looks up by message `type`. To register
 * a new job: add it to the `jobs` array; the Map is derived automatically.
 */

import type { JobDefinition } from '../define-job';
import sampleJob from './sample-job';
import processDocument from './process-document';
import dispatchFollowup from './dispatch-followup';
import agentWorkflowTick from './agent-workflow-tick';
import samplePipeline from './sample-pipeline';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const jobs: JobDefinition<any>[] = [
  sampleJob,
  processDocument,
  dispatchFollowup,
  agentWorkflowTick,
  samplePipeline,
];

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const jobByType: Map<string, JobDefinition<any>> = new Map(
  jobs.map((j) => [j.type, j]),
);

export { sampleJob, processDocument, dispatchFollowup, agentWorkflowTick, samplePipeline };
