/**
 * Assembles the order-extraction golden eval fixtures from the committed print-rfq doc
 * set (single source of truth — no hand-maintained base64/text duplication):
 *
 *   eval-fixtures/order-extraction-golden.json       — full extraction, exactMatch
 *   eval-fixtures/order-extraction-gaps-golden.json  — gap detection, exactMatch
 *   eval-fixtures/chat-grounded-print-rfq-golden.json — grounded reasoning, llmJudge
 *
 * Expected-output conventions (must stay in lockstep with the workflow
 * prompt in src/workflows/order-extraction.ts):
 *   - confidence quantization: 1.0 verbatim / 0.9 email-correction / 0.7
 *     combined-documents; unsourceable fields are value "" + confidence 0 +
 *     citation "inferred" and become gaps.
 *   - exactMatch scoring targets: `gapKeys` (deterministic identities
 *     computed by workflow code), `warnings` (deterministic validator
 *     output — the eval-fixtures test regenerates them via validateJobs so
 *     they can never drift from the validator's wording), `quotable`, and
 *     `jobs` (the LLM-authored stretch goal; the deterministic trio carries
 *     the 0.7 pass threshold at 3/4 when jobs drifts).
 *
 * Run after changing any fixture doc or the validator:
 *   node apps/agent-1/scripts/build-eval-fixtures.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';

const fix = (p) => new URL(`../fixtures/${p}`, import.meta.url);
const out = (p) => new URL(`../eval-fixtures/${p}`, import.meta.url);
const text = (p) => readFileSync(fix(p), 'utf8');
const b64 = (p) => readFileSync(fix(p)).toString('base64');

// ---------------------------------------------------------------------------
// Workspace seed — both PDF binary AND its committed deterministic extraction,
// so replay never depends on the parser re-running identically.
// ---------------------------------------------------------------------------
const files = {
  '/order-email.md': { text: text('print-rfq/order-email.md') },
  '/stock-list.md': { text: text('print-rfq/stock-list.md') },
  '/order.extracted.txt': { text: text('print-rfq/order.extracted.txt') },
  '/order.pdf': { base64: b64('print-rfq/order.pdf') },
  '/catalog.json': { text: text('catalog.json') },
};
const totalBytes = Object.values(files).reduce(
  (n, f) => n + ('text' in f ? Buffer.byteLength(f.text) : Buffer.from(f.base64, 'base64').length),
  0,
);
const workspaceSeed = { files, truncated: false, totalBytes };

// ---------------------------------------------------------------------------
// Expected extraction — the human-authored ground truth for the 8-job order.
// ---------------------------------------------------------------------------
const pdf = (row, quote, value, confidence = 1) => ({
  value,
  confidence,
  citation: { doc: 'order.pdf', locator: `row ${row}`, quote },
});
const email = (anchor, quote, value) => ({
  value,
  confidence: 0.9,
  citation: { doc: 'order-email.md', locator: `line containing "${anchor}"`, quote },
});

const EXPECTED_JOBS = [
  {
    id: 'J1',
    fields: {
      format: pdf('J1', '85x55mm', '85x55mm'),
      paper: pdf('J1', '350gsm gloss board', '350gsm gloss board'),
      colorMode: pdf('J1', '4/4', '4/4'),
      finish: pdf('J1', 'spot UV', 'spot UV'),
      quantity: pdf('J1', '500', 500),
    },
  },
  {
    id: 'J2',
    fields: {
      format: pdf('J2', 'DL', 'DL'),
      paper: pdf('J2', '150gsm silk coated', '150gsm silk coated'),
      colorMode: pdf('J2', '4/4', '4/4'),
      finish: email(
        'MATT lamination',
        'The tri-fold flyers should be MATT lamination, not gloss.',
        'matt lamination',
      ),
      quantity: pdf('J2', '2000', 2000),
    },
  },
  {
    id: 'J3',
    fields: {
      format: pdf('J3', 'A2', 'A2'),
      paper: pdf('J3', '115gsm poster paper', '115gsm poster paper'),
      colorMode: pdf('J3', '4/0', '4/0'),
      finish: pdf('J3', 'none', 'none'),
      quantity: email(
        '250 copies',
        'Bump the A2 event posters DOWN to 250 copies — the form still says 300.',
        250,
      ),
    },
  },
  {
    id: 'J4',
    fields: {
      format: pdf('J4', 'A5', 'A5'),
      paper: pdf('J4', '300gsm matt board', '300gsm matt board'),
      colorMode: pdf('J4', '4/4', '4/4'),
      finish: pdf('J4', 'matt lamination', 'matt lamination'),
      quantity: pdf('J4', '400', 400),
    },
  },
  {
    id: 'J5',
    fields: {
      format: pdf('J5', '85x55mm', '85x55mm'),
      paper: pdf('J5', '90gsm uncoated bond', '90gsm uncoated bond'),
      colorMode: pdf('J5', '4/0', '4/0'),
      finish: pdf('J5', 'soft-touch laminate', 'soft-touch laminate'),
      quantity: pdf('J5', '1000', 1000),
    },
  },
  {
    id: 'J6',
    fields: {
      format: pdf('J6', 'A4', 'A4'),
      paper: {
        value: '170gsm silk coated',
        confidence: 0.7,
        citation: {
          doc: 'stock-list.md',
          locator: 'line containing "house brochure stock"',
          quote: 'that\nmeans our house brochure stock — 170gsm silk coated.',
        },
      },
      colorMode: pdf('J6', '4/4', '4/4'),
      finish: pdf('J6', 'saddle stitch', 'saddle stitch'),
      quantity: pdf('J6', '750', 750),
    },
  },
  {
    id: 'J7',
    fields: {
      format: pdf('J7', 'A3', 'A3'),
      paper: { value: '', confidence: 0, citation: 'inferred' },
      colorMode: pdf('J7', '4/0', '4/0'),
      finish: pdf('J7', 'none', 'none'),
      quantity: pdf('J7', '50', 50),
    },
  },
  {
    id: 'J8',
    fields: {
      format: pdf('J8', '94mm-round', '94mm-round'),
      paper: pdf('J8', '350gsm gloss board', '350gsm gloss board'),
      colorMode: pdf('J8', '4/4', '4/4'),
      finish: pdf('J8', 'none', 'none'),
      quantity: pdf('J8', '5000', 5000),
    },
  },
];

// Deterministic gap identities (`field:jobIds:severity`, sorted) — mirrors
// gapKeysOf() in src/lib/extraction-schema.ts.
const EXPECTED_GAP_KEYS = ['artwork:J3:blocking', 'paper:J7:important'];

// Validator warnings in job-iteration order (J3 before J5). Detail strings
// must byte-match src/lib/catalog-validator.ts's template literals — the
// eval-fixtures test enforces this by regenerating them via validateJobs.
const EXPECTED_WARNINGS = [
  {
    jobId: 'J3',
    rule: 'offset-min-run',
    detail: 'A2 exceeds SRA3 so it must run offset, but 250 is below the offset minimum run of 500',
  },
  {
    jobId: 'J5',
    rule: 'finish-min-gsm',
    detail: 'soft-touch laminate requires 130gsm+; 90gsm uncoated bond is 90gsm',
  },
];

const workflowInput = () => ({
  kind: 'workflow',
  v: 2,
  workflow: 'order-extraction',
  payload: { trigger: 'http' },
  model: 'anthropic/claude-sonnet-4-6',
  workspaceSeed,
});

const write = (name, fixture) =>
  writeFileSync(out(name), `${JSON.stringify(fixture, null, 2)}\n`);

write('order-extraction-golden.json', {
  agentName: 'order-extraction',
  name: 'order-extraction-golden-v1',
  items: [
    {
      input: workflowInput(),
      // Flat keys ⇒ exactMatch partial credit per invariant (see
      // exactMatchScore). summary + run-meta (reviewId, runDurationMs,
      // trigger, gaps' prose) are deliberately NOT expected.
      expected: {
        jobs: EXPECTED_JOBS,
        gapKeys: EXPECTED_GAP_KEYS,
        warnings: EXPECTED_WARNINGS,
        quotable: false,
      },
      scoringMode: 'exactMatch',
    },
  ],
});

write('order-extraction-gaps-golden.json', {
  agentName: 'order-extraction',
  name: 'order-extraction-gaps-golden-v1',
  items: [
    {
      input: workflowInput(),
      expected: { gapKeys: EXPECTED_GAP_KEYS },
      scoringMode: 'exactMatch',
    },
  ],
});

// ---------------------------------------------------------------------------
// Grounded-chat reasoning episode: history carries a REAL prior tool-using
// turn (envelope fidelity); the trigger asks a question whose correct answer
// requires combining the catalog rule, the quantity breakpoint, the open
// blocking gap, and NOT inventing stock availability.
// ---------------------------------------------------------------------------
const emailText = text('print-rfq/order-email.md');
const extractedText = text('print-rfq/order.extracted.txt');

const history = [
  { role: 'user', content: 'Give me a quick summary of the Bluefin order.', timestamp: 1 },
  {
    role: 'assistant',
    content: [
      { type: 'toolCall', id: 'call_1', name: 'Read', arguments: { path: '/order-email.md' } },
    ],
    timestamp: 2,
  },
  {
    role: 'toolResult',
    toolCallId: 'call_1',
    toolName: 'Read',
    content: [{ type: 'text', text: emailText }],
    timestamp: 3,
  },
  {
    role: 'assistant',
    content: [
      { type: 'toolCall', id: 'call_2', name: 'Read', arguments: { path: '/order.extracted.txt' } },
    ],
    timestamp: 4,
  },
  {
    role: 'toolResult',
    toolCallId: 'call_2',
    toolName: 'Read',
    content: [{ type: 'text', text: extractedText }],
    timestamp: 5,
  },
  {
    role: 'assistant',
    content: [
      {
        type: 'text',
        text:
          'Order PW-2214 from Bluefin Brewing has eight jobs (order.extracted.txt: business cards, tri-fold flyers, event posters, menu cards, loyalty cards, brochures, window decals, beer mats). Two email corrections win over the form (order-email.md): the A2 event posters drop to 250 copies and the flyers switch to matt lamination. The posters\' final artwork dimensions and bleed are still outstanding, and the window decals have no paper stock specified.',
      },
    ],
    timestamp: 6,
  },
];

write('chat-grounded-print-rfq-golden.json', {
  agentName: 'chat',
  name: 'chat-grounded-print-rfq-golden-v1',
  items: [
    {
      input: {
        kind: 'chat',
        v: 2,
        history,
        trigger: {
          text:
            'The client wants to bump the A2 posters to 500 and switch them to soft-touch laminate — any problems with that, and what should we go back to them with?',
        },
        model: 'anthropic/claude-sonnet-4-5',
        workspaceSeed,
      },
      // Judge reference: a correct answer must (a) catch the laminate×115gsm
      // incompatibility citing the rule, (b) note the 500-copy offset
      // breakpoint, (c) fold the open blocking artwork gap into the client
      // reply, (d) not invent stock availability. Citation presence required.
      expected: [
        {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: [
                'Two problems and one open blocker to flag back to Bluefin:',
                '1. Soft-touch laminate is incompatible with the posters\' current stock: they are on 115gsm poster paper, and soft-touch laminate needs 130gsm and up (stock-list.md: "soft-touch laminate — 130gsm and up only"; catalog.json finishRules minGsm 130). They would have to move to a 130gsm+ coated stock.',
                '2. Quantity 500 changes the production route: A2 exceeds the SRA3 digital maximum, and 500 exactly meets the offset press minimum run (catalog.json: offset minRun 500) — so the earlier below-minimum problem at 250 copies disappears, but pricing moves to the offset regime and the quote changes shape.',
                '3. Still blocking regardless of this change: we have no final artwork dimensions or bleed for the posters (order-email.md: "the artwork for the event posters is still with our designer").',
                'Suggested reply to the client: we can do 500 A2 posters on the offset press; ask them to either pick a 130gsm+ coated stock for the soft-touch laminate or keep the current finish; and chase the final artwork/bleed before anything goes to press. Stock availability needs to be confirmed with production — it is not something we can promise from the documents.',
              ].join('\n'),
            },
          ],
        },
      ],
      scoringMode: 'llmJudge',
    },
  ],
});

console.log('wrote 3 fixtures; seed totalBytes =', totalBytes);
