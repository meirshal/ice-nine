#!/usr/bin/env node
/**
 * Price-drift check (CI job `price-drift`).
 *
 * Cloudflare publishes unit rates ONLY on docs pages — no API. This script
 * fetches each pricing page referenced by src/prices.ts and fails when a
 * price we hardcode no longer appears on its page, turning "maintain a
 * price table" into "CI tells you the day Cloudflare changes a price".
 *
 * Matching is deliberately dumb-but-robust: a price passes if its exact
 * dollar string (e.g. "$0.30", "$12.50", "$0.0000025") appears anywhere on
 * its source page. A missing string means the number changed (or the page
 * moved) — either way a human should look.
 */

const PRICES = [
  // [label, dollar-string, source page]
  ['workers requests /M', '$0.30', 'https://developers.cloudflare.com/workers/platform/pricing/'],
  ['workers CPU /M ms', '$0.02', 'https://developers.cloudflare.com/workers/platform/pricing/'],
  ['DO requests /M', '$0.15', 'https://developers.cloudflare.com/durable-objects/platform/pricing/'],
  ['DO duration /M GB-s', '$12.50', 'https://developers.cloudflare.com/durable-objects/platform/pricing/'],
  ['DO storage /GB-mo', '$0.20', 'https://developers.cloudflare.com/durable-objects/platform/pricing/'],
  ['R2 storage /GB-mo', '$0.015', 'https://developers.cloudflare.com/r2/pricing/'],
  ['R2 Class A /M', '$4.50', 'https://developers.cloudflare.com/r2/pricing/'],
  ['R2 Class B /M', '$0.36', 'https://developers.cloudflare.com/r2/pricing/'],
  ['KV reads /M', '$0.50', 'https://developers.cloudflare.com/kv/platform/pricing/'],
  ['KV writes /M', '$5.00', 'https://developers.cloudflare.com/kv/platform/pricing/'],
  ['Queues ops /M', '$0.40', 'https://developers.cloudflare.com/queues/platform/pricing/'],
  ['Containers memory /GiB-s', '$0.0000025', 'https://developers.cloudflare.com/containers/pricing/'],
  ['Containers vCPU /s', '$0.000020', 'https://developers.cloudflare.com/containers/pricing/'],
  ['Containers disk /GB-s', '$0.00000007', 'https://developers.cloudflare.com/containers/pricing/'],
];

/** Exported for tests: does the page text contain the price string? */
export function priceOnPage(pageText, dollarString) {
  return pageText.includes(dollarString);
}

async function main() {
  const pages = new Map();
  for (const url of new Set(PRICES.map(([, , u]) => u))) {
    const res = await fetch(url, { headers: { 'user-agent': 'ice-nine-price-drift/1.0' } });
    if (!res.ok) {
      console.error(`FETCH FAILED ${res.status}: ${url}`);
      process.exit(1);
    }
    pages.set(url, await res.text());
  }

  const drifted = [];
  for (const [label, dollar, url] of PRICES) {
    if (!priceOnPage(pages.get(url), dollar)) drifted.push([label, dollar, url]);
  }

  if (drifted.length > 0) {
    console.error('PRICE DRIFT DETECTED — update packages/cost/src/prices.ts:');
    for (const [label, dollar, url] of drifted) {
      console.error(`  ${label}: ${dollar} no longer found on ${url}`);
    }
    process.exit(1);
  }
  console.log(`price-drift: all ${PRICES.length} published rates verified.`);
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await main();
}
