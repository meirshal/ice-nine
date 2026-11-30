#!/usr/bin/env node

// src/cli.ts
import { Command } from "commander";

// src/commands/preview.ts
import { existsSync } from "node:fs";
import { execa as execa3 } from "execa";

// src/lib/logger.ts
import chalk from "chalk";
var logger = {
  info(message, data) {
    process.stderr.write(`${chalk.cyan("[sdlc]")} ${message}${fmt(data)}
`);
  },
  warn(message, data) {
    process.stderr.write(`${chalk.yellow("[sdlc]")} ${message}${fmt(data)}
`);
  },
  error(message, data) {
    process.stderr.write(`${chalk.red("[sdlc]")} ${message}${fmt(data)}
`);
  },
  success(message, data) {
    process.stderr.write(`${chalk.green("[sdlc]")} ${message}${fmt(data)}
`);
  }
};
function fmt(data) {
  if (!data || Object.keys(data).length === 0) return "";
  return " " + JSON.stringify(data);
}

// src/lib/pulumi.ts
import { execa } from "execa";
import { readFile } from "node:fs/promises";
var logStdio = ["ignore", process.stderr, process.stderr];
async function pulumiUp(opts) {
  const cwd = opts.workDir ?? "infra/src/preview";
  await execa("pulumi", ["stack", "select", opts.stack, "--create"], {
    cwd,
    stdio: logStdio,
    reject: false
  });
  if (opts.config) {
    for (const [k, v] of Object.entries(opts.config)) {
      await execa("pulumi", ["config", "set", k, v, "--stack", opts.stack], {
        cwd,
        stdio: logStdio
      });
    }
  }
  await execa("pulumi", ["up", "--yes", "--stack", opts.stack], {
    cwd,
    stdio: logStdio
  });
}
async function pulumiDestroy(stack, workDir = "infra/src/preview") {
  await execa("pulumi", ["destroy", "--yes", "--stack", stack], {
    cwd: workDir,
    stdio: logStdio
  });
  await execa("pulumi", ["stack", "rm", "--yes", stack], {
    cwd: workDir,
    stdio: logStdio
  });
}
async function pulumiOutputs(stack, workDir = "infra/src/preview") {
  const { stdout } = await execa("pulumi", ["stack", "output", "--json", "--stack", stack], {
    cwd: workDir
  });
  return JSON.parse(stdout);
}
async function loadPulumiOutputsFromFile(path) {
  const text = await readFile(path, "utf-8");
  return JSON.parse(text);
}

// src/lib/wrangler.ts
import { execa as execa2 } from "execa";
import { rm } from "node:fs/promises";
import { join } from "node:path";
var FLUE_APPS = /* @__PURE__ */ new Set(["agent-1"]);
var PREBUILD_APPS = /* @__PURE__ */ new Set(["web-app-1"]);
var APP_SECRETS = {
  "api-app-1": ["CORALOGIX_SEND_DATA_KEY"],
  "web-app-1": ["CORALOGIX_SEND_DATA_KEY"],
  "worker-app-1": ["CORALOGIX_SEND_DATA_KEY", "INTERNAL_TRIGGER_TOKEN"],
  scheduler: ["CORALOGIX_SEND_DATA_KEY"],
  "agent-1": ["ANTHROPIC_API_KEY", "BRAVE_SEARCH_API_KEY", "CORALOGIX_SEND_DATA_KEY", "INTERNAL_TRIGGER_TOKEN"]
};
async function putWorkerSecrets(app, workerName, cwd) {
  for (const name of APP_SECRETS[app] ?? []) {
    const value = process.env[name];
    if (!value) continue;
    await execa2("npx", ["wrangler", "secret", "put", name, "--name", workerName], {
      cwd,
      input: value,
      // stdin — never on argv
      stdout: process.stderr,
      stderr: process.stderr
    });
  }
}
async function wranglerDeploy(opts) {
  const appDir = `apps/${opts.app}`;
  if (FLUE_APPS.has(opts.app)) {
    await execa2("npx", ["flue", "build", "--target", "cloudflare"], {
      cwd: opts.cwd ?? appDir,
      stdio: ["ignore", process.stderr, process.stderr],
      env: { ...process.env, CLOUDFLARE_ENV: opts.envSlug }
    });
    const base = opts.cwd ?? appDir;
    await rm(join(base, ".wrangler", "deploy"), { recursive: true, force: true });
    await rm(join(base, "src", ".wrangler", "deploy"), { recursive: true, force: true });
    await execa2(
      "npx",
      ["wrangler", "deploy", "--cwd", `dist/ice_nine_${opts.app.replace(/-/g, "_")}`],
      { cwd: base, stdio: ["ignore", process.stderr, process.stderr] }
    );
    return;
  }
  if (PREBUILD_APPS.has(opts.app)) {
    await execa2("pnpm", ["run", "build"], {
      cwd: opts.cwd ?? appDir,
      stdio: ["ignore", process.stderr, process.stderr],
      env: { ...process.env, CLOUDFLARE_ENV: opts.envSlug }
    });
    await execa2("npx", ["wrangler", "deploy"], {
      cwd: opts.cwd ?? appDir,
      stdio: ["ignore", process.stderr, process.stderr]
    });
    return;
  }
  await execa2(
    "npx",
    ["wrangler", "deploy", "--env", opts.envSlug],
    { cwd: opts.cwd ?? appDir, stdio: ["ignore", process.stderr, process.stderr] }
  );
}
async function wranglerDelete(opts) {
  const appDir = `apps/${opts.app}`;
  const name = `ice-nine-${opts.app}-${opts.envSlug}`;
  const res = await execa2("npx", ["wrangler", "delete", "--name", name, "--force"], {
    cwd: opts.cwd ?? appDir,
    stdio: ["ignore", process.stderr, process.stderr],
    reject: false
  });
  if (res.exitCode !== 0) {
    const probe = await execa2("npx", ["wrangler", "deployments", "list", "--name", name], {
      cwd: opts.cwd ?? appDir,
      reject: false
    });
    if (probe.exitCode === 0) {
      throw new Error(`wrangler delete failed but worker ${name} still exists`);
    }
  }
}
var DEPLOY_ORDER = [
  "api-app-1",
  "agent-1",
  "worker-app-1",
  "scheduler",
  "web-app-1"
];
async function deployAllApps(envSlug) {
  for (const app of DEPLOY_ORDER) {
    await wranglerDeploy({ app, envSlug });
    await putWorkerSecrets(app, `ice-nine-${app}-${envSlug}`, `apps/${app}`);
  }
}
async function deleteAllApps(envSlug) {
  await execa2(
    "npx",
    ["wrangler", "queues", "consumer", "remove", `ice-nine-main-${envSlug}`, `ice-nine-worker-app-1-${envSlug}`],
    { cwd: "apps/worker-app-1", stdio: ["ignore", process.stderr, process.stderr], reject: false }
  );
  for (const app of [...DEPLOY_ORDER].reverse()) {
    await wranglerDelete({ app, envSlug });
  }
}

// src/commands/generate-wrangler-env.ts
import { readFile as readFile2, writeFile } from "node:fs/promises";
import { resolve } from "node:path";

// src/lib/jsonc.ts
import {
  applyEdits,
  modify,
  parse as parseJsonc
} from "jsonc-parser";
var START_RE = /\/\/\s*__preview_template:start\b/;
var END_RE = /\/\/\s*__preview_template:end\b/;
function extractPreviewTemplate(source) {
  const lines = source.split(/\r?\n/);
  let startIdx = -1;
  let endIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (startIdx === -1 && START_RE.test(lines[i])) {
      startIdx = i;
      continue;
    }
    if (startIdx !== -1 && END_RE.test(lines[i])) {
      endIdx = i;
      break;
    }
  }
  if (startIdx === -1 || endIdx === -1) return null;
  const innerLines = lines.slice(startIdx + 1, endIdx).map((line) => {
    return line.replace(/^(\s*)\/\/\s?/, "$1");
  });
  const raw = innerLines.join("\n");
  const errors = [];
  const template = parseJsonc(raw, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    throw new Error(
      `Failed to parse preview template JSON: ${errors.map((e) => `${e.error}@${e.offset}`).join(", ")}`
    );
  }
  return { template, raw };
}
function substitutePlaceholders(input, vars) {
  if (typeof input === "string") {
    return input.replace(/\{\{\s*([A-Z0-9_]+)\s*\}\}/g, (_match, key) => {
      const value = vars[key];
      if (value === void 0) {
        throw new Error(`Missing substitution for placeholder {{${key}}}`);
      }
      return value;
    });
  }
  if (Array.isArray(input)) {
    return input.map((item) => substitutePlaceholders(item, vars));
  }
  if (input && typeof input === "object") {
    const out = {};
    for (const [k, v] of Object.entries(input)) {
      out[k] = substitutePlaceholders(v, vars);
    }
    return out;
  }
  return input;
}
function setEnvBlock(source, slug, block) {
  const edits = modify(source, ["env", slug], block, {
    formattingOptions: { tabSize: 2, insertSpaces: true, eol: "\n" }
  });
  return applyEdits(source, edits);
}

// src/commands/generate-wrangler-env.ts
var SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
var PR_NUMBER_RE = /^\d{1,10}$/;
var ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
var AUD_RE = /^[a-f0-9]{32,128}$/;
var HOSTNAME_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;
var BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,62}$/;
var INFR_ENV_RE = /^(dev|staging|prod|preview-[a-z0-9-]{1,63})$/;
var VALIDATORS = {
  slug: SLUG_RE,
  prNumber: PR_NUMBER_RE,
  id: ID_RE,
  aud: AUD_RE,
  hostname: HOSTNAME_RE,
  bucket: BUCKET_RE,
  infrEnv: INFR_ENV_RE
};
function validatePlaceholderValue(key, value, kind) {
  if (!VALIDATORS[kind].test(value)) {
    logger.warn("Skipping substitution value that failed shape validation", {
      placeholder: key,
      kind
    });
    return null;
  }
  return value;
}
function buildSubstitutions(outputs, slug) {
  const subs = {};
  const put = (key, raw, kind) => {
    if (raw === void 0 || raw === null) return;
    const validated = validatePlaceholderValue(key, String(raw), kind);
    if (validated !== null) subs[key] = validated;
  };
  put("SLUG", outputs.slug ?? slug, "slug");
  const prOut = outputs.prNumberOut ?? outputs.prNumber;
  if (prOut !== void 0) put("PR_NUMBER", prOut, "prNumber");
  const prMatch = /^preview-pr-(\d+)$/.exec(slug);
  if (subs.PR_NUMBER === void 0 && prMatch) put("PR_NUMBER", prMatch[1], "prNumber");
  put("HYPERDRIVE_ID", outputs.hyperdriveId, "id");
  put("R2_BUCKET", outputs.r2BucketName ?? outputs.r2UploadsBucketName, "bucket");
  put("KV_NAMESPACE_ID", outputs.kvNamespaceId ?? outputs.kvId, "id");
  put("QUEUE_NAME", outputs.queueName, "id");
  put("DLQ_NAME", outputs.dlqName, "id");
  put("ROUTE_DOMAIN", outputs.routeDomain, "hostname");
  put("TEAM_DOMAIN", outputs.teamDomain, "hostname");
  put("API_AUD", outputs.apiAud, "aud");
  put("INFR_ENV", outputs.infrEnv, "infrEnv");
  put("FRONT_DOOR_HOSTNAME", outputs.frontDoorHostname, "hostname");
  put("AGENT_ONE_R2_BUCKET_NAME", outputs.agentOneR2BucketName, "bucket");
  put("AGENT_ONE_KV_ID", outputs.agentOneKvId, "id");
  return subs;
}
async function generateWranglerEnv(opts) {
  const root = opts.repoRoot ?? process.cwd();
  const wranglerPath = resolve(root, "apps", opts.app, "wrangler.jsonc");
  if (!opts.outputs && !opts.pulumiOutputs) {
    throw new Error("generateWranglerEnv: provide either `outputs` or `pulumiOutputs`.");
  }
  const outputs = opts.outputs ?? await loadPulumiOutputsFromFile(resolve(root, opts.pulumiOutputs));
  const source = await readFile2(wranglerPath, "utf-8");
  const extracted = extractPreviewTemplate(source);
  if (!extracted) {
    throw new Error(
      `No __preview_template block found in ${wranglerPath}. Expected '// __preview_template:start' and '// __preview_template:end' markers.`
    );
  }
  const subs = buildSubstitutions(outputs, opts.slug);
  const rendered = substitutePlaceholders(extracted.template, subs);
  const next = setEnvBlock(source, opts.slug, rendered);
  await writeFile(wranglerPath, next, "utf-8");
  return { written: true, outputFile: wranglerPath };
}
function registerGenerateWranglerEnvCommand(program2) {
  program2.command("generate-wrangler-env").description("Render the preview-template block in apps/<app>/wrangler.jsonc").requiredOption("--app <name>", "app directory name under apps/").requiredOption("--slug <slug>", "env slug (e.g. preview-pr-42)").requiredOption("--pulumi-outputs <path>", "path to Pulumi outputs JSON file").action(async (opts) => {
    const result = await generateWranglerEnv({
      app: opts.app,
      slug: opts.slug,
      pulumiOutputs: opts.pulumiOutputs
    });
    logger.success("Wrote env block", { file: result.outputFile, slug: opts.slug });
  });
}

// src/types.ts
var APPS = [
  "web-app-1",
  "api-app-1",
  "worker-app-1",
  "scheduler",
  // Flue-built: deployed from its flue build output with CLOUDFLARE_ENV set
  // at build time — see FLUE_APPS in lib/wrangler.ts.
  "agent-1"
];

// src/lib/neon-api.ts
var NEON_API_BASE = "https://console.neon.tech/api/v2";
function authHeaders() {
  const key = process.env.NEON_API_KEY;
  if (!key) {
    throw new Error("NEON_API_KEY is not set");
  }
  return {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    Accept: "application/json"
  };
}
async function createBranch(input) {
  const url = `${NEON_API_BASE}/projects/${encodeURIComponent(input.projectId)}/branches`;
  const body = {
    branch: { name: input.name, parent_id: input.parent },
    endpoints: [{ type: "read_write" }]
  };
  const res = await fetch(url, {
    method: "POST",
    headers: authHeaders(),
    body: JSON.stringify(body)
  });
  if (!res.ok) {
    throw new Error(`Neon createBranch failed: ${res.status} ${await res.text()}`);
  }
  const json = await res.json();
  return {
    id: json.branch.id,
    name: json.branch.name,
    host: json.endpoints?.[0]?.host,
    connectionUri: json.connection_uris?.[0]?.connection_uri
  };
}
async function deleteBranch(projectId, branchId) {
  const url = `${NEON_API_BASE}/projects/${encodeURIComponent(projectId)}/branches/${encodeURIComponent(branchId)}`;
  const res = await fetch(url, { method: "DELETE", headers: authHeaders() });
  if (!res.ok && res.status !== 404) {
    throw new Error(`Neon deleteBranch failed: ${res.status} ${await res.text()}`);
  }
}
async function findBranchByName(projectId, name) {
  const url = `${NEON_API_BASE}/projects/${encodeURIComponent(projectId)}/branches`;
  const res = await fetch(url, { headers: authHeaders() });
  if (!res.ok) {
    throw new Error(`Neon list branches failed: ${res.status} ${await res.text()}`);
  }
  const json = await res.json();
  const found = json.branches.find((b) => b.name === name);
  return found ? { id: found.id, name: found.name } : null;
}

// src/lib/r2.ts
var API = "https://api.cloudflare.com/client/v4";
async function emptyR2Bucket(bucketName) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !token) {
    throw new Error("emptyR2Bucket: CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN are required");
  }
  const headers = { authorization: `Bearer ${token}` };
  const base = `${API}/accounts/${accountId}/r2/buckets/${bucketName}`;
  let deleted = 0;
  for (; ; ) {
    const listRes = await fetch(`${base}/objects?per_page=500`, { headers });
    const list = await listRes.json();
    if (!list.success) {
      if (list.errors?.some((e) => e.code === 10006)) {
        logger.info("emptyR2Bucket: bucket does not exist, nothing to empty", {
          bucket: bucketName
        });
        return;
      }
      throw new Error(
        `emptyR2Bucket: list failed for ${bucketName}: ${JSON.stringify(list.errors)}`
      );
    }
    const keys = (list.result ?? []).map((o) => o.key);
    if (keys.length === 0) break;
    for (const key of keys) {
      const del = await fetch(`${base}/objects/${encodeURIComponent(key)}`, {
        method: "DELETE",
        headers
      });
      if (!del.ok) {
        throw new Error(`emptyR2Bucket: delete ${key} failed: ${del.status}`);
      }
      deleted++;
    }
  }
  logger.info("emptyR2Bucket: bucket emptied", { bucket: bucketName, deleted });
}

// src/commands/preview.ts
async function secretStackOutput(stack, name, workDir = "infra/src/preview") {
  try {
    const { stdout } = await execa3(
      "pulumi",
      ["stack", "output", name, "--show-secrets", "--stack", stack],
      { cwd: workDir }
    );
    return stdout.trim() || void 0;
  } catch {
    return void 0;
  }
}
async function runPreviewMigrations(stack) {
  const databaseUrl = await secretStackOutput(stack, "databaseUrl");
  const directUrl = await secretStackOutput(stack, "directUrl");
  if (!databaseUrl) {
    throw new Error('Pulumi output "databaseUrl" is missing \u2014 cannot apply preview migrations');
  }
  logger.info("applying migrations to preview branch");
  await execa3("pnpm", ["--filter", "@ice-nine/database", "migrate:deploy"], {
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      ...directUrl ? { DIRECT_URL: directUrl } : {}
    },
    stdio: ["ignore", process.stderr, process.stderr]
  });
  logger.success("Preview migrations applied");
}
async function seedPreviewEvalFixtures(stack, fixturesDir = "apps/agent-1/eval-fixtures") {
  if (!existsSync(fixturesDir)) {
    logger.info("no eval fixtures directory, skipping golden seed", { fixturesDir });
    return;
  }
  const databaseUrl = await secretStackOutput(stack, "directUrl");
  if (!databaseUrl) {
    logger.warn("directUrl output missing, skipping golden seed");
    return;
  }
  logger.info("seeding golden eval fixtures into preview branch");
  try {
    await execa3("node", ["packages/dev-tools/bin/sdlc.js", "evals", "seed", "--fixtures", fixturesDir], {
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: ["ignore", process.stderr, process.stderr]
    });
    logger.success("Golden eval fixtures seeded");
  } catch (err) {
    logger.warn("golden seed failed (non-fatal)", {
      error: err instanceof Error ? err.message : String(err)
    });
  }
}
function createPreviewName(branchName) {
  let name = branchName.replace(/^refs\/heads\//, "");
  name = name.replace(/^(feature\/|bug\/|bugfix\/|chore\/|fix\/|hotfix\/)/, "");
  name = name.replace(/[A-Z]+-\d+/g, "");
  name = name.replace(/_/g, "-");
  name = name.replace(/[^a-zA-Z0-9-]/g, "");
  name = name.replace(/--+/g, "-");
  name = name.replace(/^-|-$/g, "");
  name = name.substring(0, 22);
  name = name.replace(/-+$/, "");
  return name.toLowerCase();
}
function previewSlugForPr(pr) {
  return `preview-pr-${pr}`;
}
function previewStackName(slug) {
  return `organization/ice-nine-preview/${slug}`;
}
function previewUrl(slug, apex = "example.com") {
  return `https://${slug}.${apex}`;
}
function registerPreviewCommand(program2) {
  const cmd = program2.command("preview").description("Preview environment lifecycle");
  cmd.argument("[branch]", "branch name to sanitize into a slug").action((branch) => {
    if (!branch) {
      cmd.help();
      return;
    }
    process.stdout.write(`${createPreviewName(branch)}
`);
  });
  cmd.command("create").description("Create a preview environment for a PR").requiredOption("--pr <number>", "pull request number").option("--slug <slug>", "preview slug (overrides the PR-derived slug; CI passes the branch-sanitized slug)").option("--parent <ref>", "parent ref for the Neon branch", "main").option("--neon-project <id>", "override NEON_PROJECT_ID env var").action(async (opts) => {
    const slug = opts.slug ?? previewSlugForPr(opts.pr);
    const projectId = opts.neonProject ?? process.env.NEON_PROJECT_ID;
    logger.info("Creating Neon branch", { slug, parent: opts.parent });
    if (projectId) {
      await createBranch({ projectId, name: `preview/${slug}`, parent: opts.parent });
    } else {
      logger.warn("NEON_PROJECT_ID not set \u2014 skipping Neon branch creation");
    }
    logger.info("Pulumi up preview stack", { stack: previewStackName(slug) });
    const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
    if (!accountId) throw new Error("CLOUDFLARE_ACCOUNT_ID env var is required");
    await pulumiUp({
      stack: previewStackName(slug),
      config: {
        "ice-nine-preview:accountId": accountId,
        "ice-nine-preview:globalStackRef": process.env.PULUMI_GLOBAL_STACK_REF ?? "organization/ice-nine-global/global",
        "ice-nine-preview:envStackRef": process.env.PULUMI_ENV_STACK_REF ?? "organization/ice-nine-environment/dev",
        "ice-nine-preview:prNumber": String(opts.pr)
      }
    });
    logger.info("Generating wrangler env blocks", { slug });
    const outputs = await pulumiOutputs(previewStackName(slug));
    for (const app of APPS) {
      await generateWranglerEnv({ app, slug, outputs });
    }
    await runPreviewMigrations(previewStackName(slug));
    await seedPreviewEvalFixtures(previewStackName(slug));
    const coralogixSendDataKey = outputs.coralogixSendDataKey;
    if (coralogixSendDataKey) {
      process.env.CORALOGIX_SEND_DATA_KEY = coralogixSendDataKey;
    }
    logger.info("Deploying Workers");
    await deployAllApps(slug);
    const url = outputs.previewUrl ?? previewUrl(slug);
    logger.success("Preview ready", { url });
    process.stdout.write(`preview_url=${url}
`);
    process.stdout.write(`api_url=${url}/api
`);
  });
  cmd.command("delete").description("Destroy a preview environment for a PR").requiredOption("--pr <number>", "pull request number").option("--slug <slug>", "preview slug (overrides the PR-derived slug; CI passes the branch-sanitized slug)").option("--neon-project <id>", "override NEON_PROJECT_ID env var").action(async (opts) => {
    const slug = opts.slug ?? previewSlugForPr(opts.pr);
    logger.info("Deleting Workers", { slug });
    await deleteAllApps(slug);
    await emptyR2Bucket(`ice-nine-preview-${slug}-uploads`);
    await emptyR2Bucket(`ice-nine-preview-${slug}-agent-1`);
    logger.info("Destroying Pulumi stack", { stack: previewStackName(slug) });
    await pulumiDestroy(previewStackName(slug));
    const projectId = opts.neonProject ?? process.env.NEON_PROJECT_ID;
    if (projectId) {
      const branch = await findBranchByName(projectId, `preview/${slug}`);
      if (branch) {
        logger.info("Deleting Neon branch", { branchId: branch.id });
        await deleteBranch(projectId, branch.id);
      }
    }
    logger.success("Preview deleted");
  });
  cmd.command("url").description("Print the preview URL for a PR").requiredOption("--pr <number>", "pull request number").option("--slug <slug>", "preview slug (overrides the PR-derived slug)").action((opts) => {
    process.stdout.write(`${previewUrl(opts.slug ?? previewSlugForPr(opts.pr))}
`);
  });
  cmd.command("refresh").description("Re-deploy the preview Workers without touching Neon/Pulumi state").requiredOption("--pr <number>", "pull request number").option("--slug <slug>", "preview slug (overrides the PR-derived slug)").action(async (opts) => {
    const slug = opts.slug ?? previewSlugForPr(opts.pr);
    logger.info("Refreshing Workers", { slug });
    const outputs = await pulumiOutputs(previewStackName(slug));
    for (const app of APPS) {
      await generateWranglerEnv({ app, slug, outputs });
    }
    await runPreviewMigrations(previewStackName(slug));
    await deployAllApps(slug);
    logger.success("Refresh complete");
  });
  cmd.command("outputs").description("Print the Pulumi stack outputs for a preview PR").requiredOption("--pr <number>", "pull request number").option("--slug <slug>", "preview slug (overrides the PR-derived slug)").action(async (opts) => {
    const slug = opts.slug ?? previewSlugForPr(opts.pr);
    const outputs = await pulumiOutputs(previewStackName(slug));
    process.stdout.write(`${JSON.stringify(outputs, null, 2)}
`);
  });
}

// src/commands/detect-changes.ts
import { execa as execa4 } from "execa";
function bucketPaths(paths) {
  const seen = /* @__PURE__ */ new Map();
  for (const raw of paths) {
    const p = raw.trim();
    if (!p) continue;
    const appMatch = /^apps\/([^/]+)/.exec(p);
    if (appMatch) {
      const name = appMatch[1];
      const key2 = `app:${name}`;
      if (!seen.has(key2)) {
        seen.set(key2, {
          package: `@ice-nine/${name}`,
          path: `apps/${name}`,
          kind: "app"
        });
      }
      continue;
    }
    const pkgMatch = /^packages\/([^/]+)/.exec(p);
    if (pkgMatch) {
      const name = pkgMatch[1];
      const key2 = `pkg:${name}`;
      if (!seen.has(key2)) {
        seen.set(key2, {
          package: `@ice-nine/${name}`,
          path: `packages/${name}`,
          kind: "package"
        });
      }
      continue;
    }
    if (/^infra\//.test(p)) {
      const key2 = "infra";
      if (!seen.has(key2)) {
        seen.set(key2, {
          package: "@ice-nine/infra",
          path: "infra",
          kind: "infra"
        });
      }
      continue;
    }
    const key = `root:${p.split("/")[0]}`;
    if (!seen.has(key)) {
      seen.set(key, {
        package: "<root>",
        path: p.split("/")[0],
        kind: "root"
      });
    }
  }
  return Array.from(seen.values()).sort((a, b) => a.path.localeCompare(b.path));
}
async function resolveBaseRef(base) {
  const candidates = base.startsWith("origin/") ? [base] : [base, `origin/${base}`];
  for (const ref of candidates) {
    const { exitCode } = await execa4(
      "git",
      ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`],
      { reject: false }
    );
    if (exitCode === 0) return ref;
  }
  return base;
}
async function detectChanges(opts = {}) {
  const base = opts.base ?? "main";
  const head = opts.head ?? "HEAD";
  let paths;
  if (opts.changedPaths) {
    paths = opts.changedPaths;
  } else {
    const resolvedBase = await resolveBaseRef(base);
    const { stdout } = await execa4("git", ["diff", "--name-only", `${resolvedBase}...${head}`]);
    paths = stdout.split(/\r?\n/);
  }
  return { base, head, changed: bucketPaths(paths) };
}
var WORKER_APPS = [
  "web-app-1",
  "api-app-1",
  "worker-app-1",
  "scheduler",
  "agent-1"
];
function toGithubOutputs(result) {
  const changedApps = new Set(
    result.changed.filter((c) => c.kind === "app").map((c) => c.path.replace(/^apps\//, ""))
  );
  const migrations = result.changed.some((c) => c.path === "packages/database");
  const sharedChange = result.changed.some((c) => c.kind !== "app");
  if (sharedChange) for (const app of WORKER_APPS) changedApps.add(app);
  const lines = WORKER_APPS.map(
    (app) => `${app}=${changedApps.has(app) ? "true" : "false"}`
  );
  lines.push(`migrations=${migrations ? "true" : "false"}`);
  const services = [
    ...WORKER_APPS.filter((app) => changedApps.has(app)),
    ...migrations ? ["migrations"] : []
  ];
  lines.push(`services=${services.join(" ")}`);
  return lines.join("\n");
}
function registerDetectChangesCommand(program2) {
  program2.command("detect-changes").description("Detect which apps/packages changed since the base branch").argument("[base]", "base ref to diff against (same as --base)").option("--base <ref>", "base ref to diff against", "main").option("--head <ref>", "head ref", "HEAD").option(
    "--format <format>",
    'output format: "json" or "github" (key=value lines for GITHUB_OUTPUT)',
    "json"
  ).action(async (baseArg, opts) => {
    try {
      const result = await detectChanges({ base: baseArg ?? opts.base, head: opts.head });
      if (opts.format === "github") {
        process.stdout.write(`${toGithubOutputs(result)}
`);
      } else {
        process.stdout.write(`${JSON.stringify(result, null, 2)}
`);
      }
    } catch (err) {
      logger.error("detect-changes failed", { error: String(err) });
      process.exitCode = 1;
    }
  });
}

// src/commands/neon.ts
import { execa as execa5 } from "execa";
async function runDbScript(script, args) {
  await execa5("pnpm", ["--filter", "@ice-nine/database", script, ...args], {
    stdio: "inherit"
  });
}
function registerNeonCommand(program2) {
  const cmd = program2.command("neon").description("Neon branch helpers");
  cmd.command("branch:create").description("Create a Neon branch for a preview PR").requiredOption("--pr <number>", "pull request number").action(async (opts) => {
    const slug = previewSlugForPr(opts.pr);
    await runDbScript("neon:branch:create", ["--", "--name", `preview/${slug}`]);
  });
  cmd.command("branch:delete").description("Delete a Neon branch for a preview PR").requiredOption("--pr <number>", "pull request number").action(async (opts) => {
    const slug = previewSlugForPr(opts.pr);
    await runDbScript("neon:branch:delete", ["--", "--name", `preview/${slug}`]);
  });
  cmd.command("url").description("Print the connection URL for a Neon branch / env").requiredOption("--env <env>", "environment name (dev|staging|prod|preview-pr-<N>)").action(async (opts) => {
    await runDbScript("neon:branch:get-url", ["--", "--env", opts.env]);
  });
}

// src/commands/env.ts
import { writeFile as writeFile2, access } from "node:fs/promises";
import { resolve as resolve2 } from "node:path";
import { createInterface } from "node:readline/promises";
var EXPECTED_VARS = [
  ["CLOUDFLARE_API_TOKEN", "wrangler / Cloudflare API auth"],
  ["CLOUDFLARE_ACCOUNT_ID", "Cloudflare account"],
  ["NEON_API_KEY", "Neon control-plane API"],
  ["NEON_PROJECT_ID", "Neon project for this template"],
  ["DESCOPE_PROJECT_ID", "Descope project identifier"],
  ["DESCOPE_MANAGEMENT_KEY", "Descope management key (SECRET)"],
  ["R2_ACCESS_KEY_ID", "R2 S3-compatible access key"],
  ["R2_SECRET_ACCESS_KEY", "R2 S3-compatible secret (SECRET)"],
  ["PULUMI_CONFIG_PASSPHRASE", "Pulumi state encryption passphrase (SECRET)"]
];
function registerEnvCommand(program2) {
  const cmd = program2.command("env").description("Local env-file helpers");
  cmd.command("scaffold").description("Write .env.local.example to repo root (or chosen path)").option("--out <path>", "output file path", ".env.local.example").option("--yes", "non-interactive \u2014 write without prompting", false).action(async (opts) => {
    const outPath = resolve2(process.cwd(), opts.out);
    const exists = await access(outPath).then(() => true).catch(() => false);
    if (exists && !opts.yes) {
      const rl = createInterface({ input: process.stdin, output: process.stderr });
      const answer = (await rl.question(`${outPath} exists. Overwrite? [y/N] `)).trim().toLowerCase();
      rl.close();
      if (answer !== "y" && answer !== "yes") {
        logger.warn("Aborted");
        return;
      }
    }
    const body = renderTemplate();
    await writeFile2(outPath, body, "utf-8");
    logger.success("Wrote env scaffold", { file: outPath });
  });
}
function renderTemplate() {
  const lines = [
    "# .env.local.example \u2014 fill in values and rename to .env.local",
    "# DO NOT commit .env.local. .gitignore covers it at the repo root.",
    ""
  ];
  for (const [name, desc] of EXPECTED_VARS) {
    lines.push(`# ${desc}`);
    lines.push(`${name}=`);
    lines.push("");
  }
  return lines.join("\n");
}

// src/commands/fetch-claude-tickets.ts
var DEFAULT_STATE = "Ready for Claude";
var DEFAULT_LIMIT = 10;
var DEFAULT_ENDPOINT = "https://api.linear.app/graphql";
var TICKETS_QUERY = `query FetchClaudeTickets($filter: IssueFilter, $first: Int!) {
  issues(filter: $filter, first: $first) {
    nodes {
      id
      identifier
      title
      url
    }
  }
}`;
async function fetchClaudeTickets(opts) {
  const state = opts.state ?? DEFAULT_STATE;
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const endpoint = opts.endpoint ?? DEFAULT_ENDPOINT;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const filter = {
    state: { name: { eq: state } }
  };
  if (opts.teamId) {
    filter.team = { id: { eq: opts.teamId } };
  }
  const response = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: opts.apiKey
    },
    body: JSON.stringify({
      query: TICKETS_QUERY,
      variables: { filter, first: limit }
    })
  });
  if (!response.ok) {
    const text = await response.text().catch(() => "<unreadable>");
    throw new Error(
      `Linear API responded ${response.status} ${response.statusText}: ${text}`
    );
  }
  const json = await response.json();
  if (json.errors && json.errors.length > 0) {
    throw new Error(`Linear API error: ${json.errors.map((e) => e.message).join("; ")}`);
  }
  const nodes = json.data?.issues?.nodes ?? [];
  return nodes.map((n) => ({
    id: n.identifier,
    title: n.title,
    url: n.url
  }));
}
function registerFetchClaudeTicketsCommand(program2) {
  program2.command("fetch-claude-tickets").description("Fetch Linear tickets in a given state and emit JSON to stdout").argument("[limit]", "max tickets to return (overrides --limit)", (v) => parseInt(v, 10)).option("--state <name>", "Linear workflow-state name", DEFAULT_STATE).option("--team-id <id>", "Linear team id (defaults to LINEAR_TEAM_ID env)").option("--limit <N>", "max tickets to return", (v) => parseInt(v, 10), DEFAULT_LIMIT).action(
    async (positionalLimit, opts) => {
      const apiKey = process.env.LINEAR_API_KEY;
      if (!apiKey) {
        logger.error("fetch-claude-tickets: LINEAR_API_KEY is not set");
        process.exitCode = 1;
        return;
      }
      const teamId = opts.teamId ?? process.env.LINEAR_TEAM_ID;
      const limit = positionalLimit ?? opts.limit;
      try {
        const tickets = await fetchClaudeTickets({
          apiKey,
          state: opts.state,
          teamId,
          limit
        });
        process.stdout.write(`${JSON.stringify(tickets)}
`);
        logger.success("fetch-claude-tickets: returned tickets", {
          count: tickets.length,
          state: opts.state
        });
      } catch (err) {
        logger.error("fetch-claude-tickets failed", {
          error: err instanceof Error ? err.message : String(err)
        });
        process.exitCode = 1;
      }
    }
  );
}

// src/commands/bootstrap.ts
import { execa as execa6 } from "execa";
import { randomBytes } from "node:crypto";
import { writeFile as writeFile3, rename, access as access2 } from "node:fs/promises";

// src/lib/cloudflare-tokens.ts
import { createHash } from "node:crypto";
var API2 = "https://api.cloudflare.com/client/v4";
var SCOPE_MARKER = {
  account: "com.cloudflare.api.account",
  zone: "com.cloudflare.api.account.zone",
  r2: "com.cloudflare.edge.r2.bucket"
};
var PROJECT_TOKEN_GROUPS = [
  // Workers platform
  { name: "Workers Scripts Write", scope: "account" },
  { name: "Workers KV Storage Write", scope: "account" },
  // NOTE: this is the ACCOUNT-scoped R2 group; its only valid
  // resource is `account.<id>: '*'` — it cannot be pinned to specific buckets.
  // Per-bucket scoping uses a DIFFERENT group ("Workers R2 Storage Bucket Item
  // Write", r2 scope — see R2_ITEM_WRITE_GROUP), and the target bucket names
  // aren't known at token-mint time (Pulumi/wrangler create them later), so the
  // CI token keeps account-wide R2 here. Tighten if bucket names become fixed.
  { name: "Workers R2 Storage Write", scope: "account" },
  { name: "Queues Write", scope: "account" },
  { name: "Hyperdrive Write", scope: "account" },
  { name: "Workers Tail Read", scope: "account" },
  { name: "Workers Observability Write", scope: "account" },
  { name: "Account Settings Read", scope: "account" },
  // Zero Trust / Access (apps only).
  //
  // "Access: Apps and Policies Write" STAYS: the environment + preview Pulumi
  // stacks create a ZeroTrustAccessApplication per env/PR (see
  // infra/lib/workers/access.ts `createSelfHostedApp`), and CI drives those
  // `pulumi up` runs with this token.
  //
  // SECURITY: "Access: Organizations, Identity Providers, and
  // Groups Write" is deliberately NOT granted. It is only needed to manage the
  // Descope OIDC IdP, which lives in the `global` stack — a one-time setup
  // applied with the human's bootstrap token, NOT by day-to-day CI. Keeping IdP
  // + org write out of the shared CI token removes the ability to tamper with
  // the account's identity providers from any CI run.
  { name: "Access: Apps and Policies Write", scope: "account" },
  // Observability / Logpush. NOTE: `Account API Tokens Write` is deliberately
  // NOT here — Cloudflare rejects it on an API-minted token ("sub-token is not
  // allowed to have permissions to manage other tokens", [1001]). The Logpush
  // R2 token is therefore minted by `sdlc bootstrap` (which uses the human's
  // bootstrap token) and fed to the shared stack via config, not auto-minted.
  { name: "Logs Write", scope: "account" },
  // Zone-scoped: custom domains (DNS + certs + routes)
  { name: "Zone Read", scope: "zone" },
  { name: "DNS Write", scope: "zone" },
  { name: "SSL and Certificates Write", scope: "zone" },
  { name: "Workers Routes Write", scope: "zone" },
  // Zone-scoped: WAF / rate-limiting rulesets. REQUIRED for the front-door
  // rate-limit Ruleset. The environment + preview Pulumi
  // stacks create a zone Ruleset via `POST /zones/:id/rulesets`
  // (infra/lib/workers/ratelimit.ts), which returns 403 Forbidden without
  // this group — blocking every dev deploy.
  //
  // NOTE: `Zone WAF Write` must match the account's permission-groups catalog
  // exactly (maps to dashboard "Zone > WAF > Edit"). If the catalog uses a
  // different exact string on your account, `resolveGroupIds` throws a clear
  // error listing the available groups — verify the name when re-minting.
  { name: "Zone WAF Write", scope: "zone" }
];
var R2_ITEM_WRITE_GROUP = {
  name: "Workers R2 Storage Bucket Item Write",
  scope: "r2"
};
async function cfFetch(authToken, path, init) {
  const res = await fetch(`${API2}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${authToken}`,
      "Content-Type": "application/json",
      ...init?.headers ?? {}
    }
  });
  const body = await res.json();
  if (!res.ok || !body.success) {
    const msg = body.errors?.map((e) => `[${e.code}] ${e.message}`).join("; ") || res.statusText;
    throw new Error(`Cloudflare API ${init?.method ?? "GET"} ${path} failed: ${msg}`);
  }
  return body.result;
}
async function listPermissionGroups(authToken, accountId) {
  return cfFetch(
    authToken,
    `/accounts/${accountId}/tokens/permission_groups?per_page=1000`
  );
}
function resolveGroupIds(all, wanted) {
  const out = {};
  const missing = [];
  for (const w of wanted) {
    const marker = SCOPE_MARKER[w.scope];
    const match = all.find(
      (g) => g.name === w.name && (g.scopes ?? []).some((s) => s === marker)
    );
    if (match) out[`${w.scope}:${w.name}`] = match.id;
    else missing.push(`${w.name} (${w.scope})`);
  }
  if (missing.length) {
    throw new Error(
      `Permission groups not found on this account: ${missing.join(", ")}. The account may not have those products enabled.`
    );
  }
  return out;
}
function buildProjectTokenPolicies(accountId, zoneId, resolved) {
  const accountGroups = PROJECT_TOKEN_GROUPS.filter((g) => g.scope === "account");
  const zoneGroups = PROJECT_TOKEN_GROUPS.filter((g) => g.scope === "zone");
  return [
    {
      effect: "allow",
      permission_groups: accountGroups.map((g) => ({ id: resolved[`account:${g.name}`] })),
      resources: { [`com.cloudflare.api.account.${accountId}`]: "*" }
    },
    {
      effect: "allow",
      permission_groups: zoneGroups.map((g) => ({ id: resolved[`zone:${g.name}`] })),
      resources: { [`com.cloudflare.api.account.zone.${zoneId}`]: "*" }
    }
  ];
}
function buildR2BucketTokenPolicy(accountId, bucketName, r2ItemWriteGroupId) {
  return {
    effect: "allow",
    permission_groups: [{ id: r2ItemWriteGroupId }],
    resources: {
      [`com.cloudflare.edge.r2.bucket.${accountId}_default_${bucketName}`]: "*"
    }
  };
}
function deriveR2S3Credentials(token) {
  return {
    accessKeyId: token.id,
    secretAccessKey: createHash("sha256").update(token.value).digest("hex")
  };
}
async function createAccountToken(authToken, accountId, name, policies) {
  return cfFetch(authToken, `/accounts/${accountId}/tokens`, {
    method: "POST",
    body: JSON.stringify({ name, policies })
  });
}
async function deleteAccountToken(authToken, accountId, tokenId) {
  await cfFetch(authToken, `/accounts/${accountId}/tokens/${tokenId}`, { method: "DELETE" });
}
async function getZoneId(authToken, zoneName) {
  const zones = await cfFetch(
    authToken,
    `/zones?name=${encodeURIComponent(zoneName)}`
  );
  const zone = zones[0];
  if (!zone) throw new Error(`Zone "${zoneName}" not found on this account.`);
  return zone.id;
}
async function ensureR2Bucket(authToken, accountId, bucketName) {
  try {
    await cfFetch(authToken, `/accounts/${accountId}/r2/buckets`, {
      method: "POST",
      body: JSON.stringify({ name: bucketName })
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (!/already exists|10004/i.test(msg)) throw err;
  }
}

// src/commands/bootstrap.ts
var CREDENTIALS_PATH = "scripts/dev-credentials.sh";
function renderCredentialsFile(values) {
  return `# Generated by \`sdlc bootstrap\` \u2014 gitignored. Source it: source ${CREDENTIALS_PATH}
# Secrets live here and (optionally) in GitHub Actions secrets. Nowhere else.

# --- Cloudflare -------------------------------------------------------------
export CLOUDFLARE_API_TOKEN="${values.projectToken}"

# --- Pulumi state backend (Cloudflare R2, S3-compatible) --------------------
export AWS_ACCESS_KEY_ID="${values.r2.accessKeyId}"
export AWS_SECRET_ACCESS_KEY="${values.r2.secretAccessKey}"

export PULUMI_CONFIG_PASSPHRASE="${values.passphrase}"

# --- Logpush \u2192 R2 (consumed by the \`shared\` stack) ---------------------------
# API-minted tokens cannot carry "Account API Tokens Write" (Cloudflare [1001]),
# so the shared stack can't mint this itself when driven by the project token.
# Bootstrap mints it instead; infra/src/shared reads these env vars as its
# fallback when the pulumi config secrets are unset.
export LOGPUSH_R2_ACCESS_KEY_ID="${values.logpush.accessKeyId}"
export LOGPUSH_R2_SECRET_ACCESS_KEY="${values.logpush.secretAccessKey}"

# --- Neon -------------------------------------------------------------------
export NEON_API_KEY="${values.neonApiKey}"
`;
}
async function fileExists(path) {
  try {
    await access2(path);
    return true;
  } catch {
    return false;
  }
}
async function ghSecret(repo, name, value) {
  await execa6("gh", ["secret", "set", name, "--repo", repo], {
    input: value,
    stdout: "ignore",
    stderr: process.stderr
  });
}
function decideRemoteAction(originUrl, repo) {
  if (!originUrl) return "add-and-push";
  const normalized = originUrl.replace(/^git@github\.com:/, "").replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "");
  return normalized === repo ? "push" : "leave";
}
async function ensureGhRepo(repo, isPublic) {
  const view = await execa6("gh", ["repo", "view", repo], { reject: false, stdout: "ignore", stderr: "ignore" });
  if (view.exitCode === 0) {
    logger.info("GitHub repo exists", { repo });
  } else {
    logger.info("Creating GitHub repo", { repo, visibility: isPublic ? "public" : "private" });
    await execa6("gh", ["repo", "create", repo, isPublic ? "--public" : "--private"], {
      stdout: "ignore",
      stderr: process.stderr
    });
    logger.success("GitHub repo created", { repo });
  }
  const originRes = await execa6("git", ["remote", "get-url", "origin"], { reject: false });
  const origin = originRes.exitCode === 0 ? originRes.stdout.trim() : null;
  const action = decideRemoteAction(origin, repo);
  const url = `https://github.com/${repo}.git`;
  if (action === "add-and-push") {
    await execa6("git", ["remote", "add", "origin", url]);
    await execa6("git", ["push", "-u", "origin", "HEAD"], { stdout: process.stderr, stderr: process.stderr });
    logger.success("Added origin + pushed", { repo });
  } else if (action === "push") {
    await execa6("git", ["push", "-u", "origin", "HEAD"], { stdout: process.stderr, stderr: process.stderr });
    logger.success("Pushed to origin", { repo });
  } else {
    logger.warn(
      `origin points elsewhere (${origin}) \u2014 not re-pointing it. To adopt the new repo: git remote set-url origin ${url} && git push -u origin HEAD`
    );
  }
}
var REQUIRED_STATUS_CHECKS = [
  "track-changes",
  "lint",
  "build-web-app-1",
  "build-api-app-1",
  "build-worker-app-1",
  "build-scheduler",
  "build-agent-1",
  "spawn-preview"
];
function buildBranchProtectionPayload() {
  return {
    required_status_checks: {
      strict: true,
      contexts: [...REQUIRED_STATUS_CHECKS]
    },
    enforce_admins: true,
    required_pull_request_reviews: null,
    restrictions: null,
    allow_force_pushes: false,
    allow_deletions: false
  };
}
async function ensureDependabotAlerts(repo) {
  const res = await execa6("gh", ["api", "-X", "PUT", `repos/${repo}/vulnerability-alerts`], { reject: false });
  if (res.exitCode === 0) {
    logger.success("Dependabot alerts enabled", { repo });
  } else {
    logger.warn("Could not enable Dependabot alerts \u2014 turn them on in the repo settings (Security \u2192 Dependabot alerts)", {
      repo
    });
  }
}
async function ensureBranchProtection(repo) {
  logger.info("Configuring branch protection on main", { repo });
  const res = await execa6(
    "gh",
    ["api", "-X", "PUT", `repos/${repo}/branches/main/protection`, "-H", "Accept: application/vnd.github+json", "--input", "-"],
    { input: JSON.stringify(buildBranchProtectionPayload()), reject: false }
  );
  if (res.exitCode === 0) {
    logger.success("Branch protection applied to main", { checks: REQUIRED_STATUS_CHECKS.length });
    return;
  }
  const stderr = String(res.stderr ?? "");
  const isPlanGate = res.exitCode === 1 && (/\b403\b/.test(stderr) || /upgrade to github pro|make this repository public/i.test(stderr));
  if (isPlanGate) {
    logger.warn(
      "Branch protection not applied \u2014 requires GitHub Team/Pro for private repos or a public repo. Configure required checks manually once the plan supports it."
    );
    return;
  }
  logger.warn("Branch protection not applied \u2014 unexpected error (continuing)", {
    exitCode: res.exitCode,
    error: stderr.trim() || "unknown"
  });
}
function registerBootstrapCommand(program2) {
  program2.command("bootstrap").description("One-time credential + state-backend setup for a new project").requiredOption("--account-id <id>", "Cloudflare account id").requiredOption("--zone <name>", "registered zone owning the front-door domain (e.g. example.com)").option("--state-bucket <name>", "R2 bucket for Pulumi state", "ice-nine-pulumi-state").option("--logs-bucket <name>", "R2 bucket the shared stack ships Logpush to", "ice-nine-shared-logs").option(
    "--gh-repo <owner/repo>",
    "GitHub repo for CI: created if missing (private), origin wired + pushed, main branch protection (required checks) configured, CI secret set pushed"
  ).option("--gh-public", "create the GitHub repo as public instead of private").option(
    "--revoke-bootstrap-token <id>",
    "revoke the bootstrap token (by id) at the end; omit to keep it and revoke manually"
  ).option("--force", `overwrite an existing ${CREDENTIALS_PATH}`).option("--dry-run", "preflight + report what would be created; mint/write nothing").action(async (opts) => {
    const bootstrapToken = process.env.CF_BOOTSTRAP_TOKEN;
    if (!bootstrapToken) {
      throw new Error(
        "CF_BOOTSTRAP_TOKEN is not set. Create a token with `Account API Tokens: Edit` (dash \u2192 My Profile \u2192 API Tokens) and export it: export CF_BOOTSTRAP_TOKEN=\u2026"
      );
    }
    const neonApiKey = process.env.NEON_API_KEY ?? "REPLACE_ME";
    const { accountId, zone } = opts;
    logger.info("Preflight: verifying the bootstrap token can mint + resolving the zone");
    const groups = await listPermissionGroups(bootstrapToken, accountId);
    const projectGroupIds = resolveGroupIds(groups, PROJECT_TOKEN_GROUPS);
    const r2GroupIds = resolveGroupIds(groups, [R2_ITEM_WRITE_GROUP]);
    const zoneId = await getZoneId(bootstrapToken, zone);
    logger.success("Preflight OK", {
      zone,
      zoneId,
      projectPermissions: Object.keys(projectGroupIds).length
    });
    if (opts.dryRun) {
      logger.info("[dry-run] would mint project token", {
        name: "ice-nine-project",
        policies: 2
      });
      logger.info("[dry-run] would create state bucket", { bucket: opts.stateBucket });
      logger.info("[dry-run] would mint R2 state token + Logpush R2 token", {
        logsBucket: opts.logsBucket
      });
      logger.info("[dry-run] would write " + CREDENTIALS_PATH);
      if (opts.ghRepo)
        logger.info("[dry-run] would ensure GitHub repo exists + push code + configure main branch protection + CI secrets", {
          repo: opts.ghRepo,
          visibility: opts.ghPublic ? "public" : "private"
        });
      logger.info(
        "[dry-run] bootstrap token: " + (opts.revokeBootstrapToken ? `would revoke id ${opts.revokeBootstrapToken}` : "left in place (revoke manually)")
      );
      return;
    }
    if (await fileExists(CREDENTIALS_PATH) && !opts.force) {
      throw new Error(
        `${CREDENTIALS_PATH} already exists. Re-run with --force to overwrite (the current file is backed up to .bak first).`
      );
    }
    logger.info("Minting the project token (CLOUDFLARE_API_TOKEN)");
    const projectToken = await createAccountToken(
      bootstrapToken,
      accountId,
      "ice-nine-project",
      buildProjectTokenPolicies(accountId, zoneId, projectGroupIds)
    );
    logger.success("Project token minted", { id: projectToken.id });
    logger.info("Creating the Pulumi-state R2 bucket", { bucket: opts.stateBucket });
    await ensureR2Bucket(projectToken.value, accountId, opts.stateBucket);
    logger.info("Minting the R2 state-backend token");
    const r2Token = await createAccountToken(
      bootstrapToken,
      accountId,
      `ice-nine-pulumi-state-${opts.stateBucket}`,
      [buildR2BucketTokenPolicy(accountId, opts.stateBucket, r2GroupIds[`r2:${R2_ITEM_WRITE_GROUP.name}`])]
    );
    const r2 = deriveR2S3Credentials(r2Token);
    logger.info("Minting the Logpush R2 token", { bucket: opts.logsBucket });
    const logpushToken = await createAccountToken(
      bootstrapToken,
      accountId,
      `ice-nine-logpush-r2-${opts.logsBucket}`,
      [buildR2BucketTokenPolicy(accountId, opts.logsBucket, r2GroupIds[`r2:${R2_ITEM_WRITE_GROUP.name}`])]
    );
    const logpush = deriveR2S3Credentials(logpushToken);
    const passphrase = randomBytes(24).toString("base64url");
    if (await fileExists(CREDENTIALS_PATH)) {
      await rename(CREDENTIALS_PATH, `${CREDENTIALS_PATH}.bak`);
      logger.warn(`Backed up existing credentials to ${CREDENTIALS_PATH}.bak`);
    }
    await writeFile3(
      CREDENTIALS_PATH,
      renderCredentialsFile({ projectToken: projectToken.value, r2, logpush, passphrase, neonApiKey }),
      { mode: 384 }
    );
    logger.success(`Wrote ${CREDENTIALS_PATH}`, {
      neon: neonApiKey === "REPLACE_ME" ? "still REPLACE_ME \u2014 set NEON_API_KEY and re-run, or edit" : "from env"
    });
    if (opts.ghRepo) {
      await ensureGhRepo(opts.ghRepo, opts.ghPublic ?? false);
      await ensureBranchProtection(opts.ghRepo);
      await ensureDependabotAlerts(opts.ghRepo);
      logger.info("Pushing CI secrets", { repo: opts.ghRepo });
      const secrets = {
        CLOUDFLARE_API_TOKEN: projectToken.value,
        CLOUDFLARE_ACCOUNT_ID: accountId,
        R2_PULUMI_STATE_ACCESS_KEY_ID: r2.accessKeyId,
        R2_PULUMI_STATE_SECRET_ACCESS_KEY: r2.secretAccessKey,
        PULUMI_CONFIG_PASSPHRASE: passphrase,
        LOGPUSH_R2_ACCESS_KEY_ID: logpush.accessKeyId,
        LOGPUSH_R2_SECRET_ACCESS_KEY: logpush.secretAccessKey
      };
      if (neonApiKey !== "REPLACE_ME") secrets.NEON_API_KEY = neonApiKey;
      for (const [name, value] of Object.entries(secrets)) {
        await ghSecret(opts.ghRepo, name, value);
        logger.info(`  set ${name}`);
      }
    }
    if (opts.revokeBootstrapToken) {
      logger.info("Revoking the bootstrap token", { id: opts.revokeBootstrapToken });
      try {
        await deleteAccountToken(bootstrapToken, accountId, opts.revokeBootstrapToken);
        logger.success("Bootstrap token revoked");
      } catch (err) {
        logger.warn("Revocation failed \u2014 delete it manually in the dashboard", {
          error: err instanceof Error ? err.message : String(err)
        });
      }
    } else {
      logger.warn(
        "Bootstrap token left in place. Delete it in the dashboard (My Profile \u2192 API Tokens) now that the project + R2 tokens exist \u2014 nothing else needs it."
      );
    }
    logger.success("Bootstrap complete");
    process.stderr.write(
      [
        "",
        'Next steps (see README \u2192 "Starting a new project"):',
        `  1. source ${CREDENTIALS_PATH}`,
        neonApiKey === "REPLACE_ME" ? "  2. set NEON_API_KEY in the file (bootstrap cannot mint Neon keys)" : "  2. (NEON_API_KEY already set)",
        `  3. pulumi login "s3://${opts.stateBucket}?endpoint=${accountId}.r2.cloudflarestorage.com&region=auto&s3ForcePathStyle=true"`,
        "  4. configure + apply the global \u2192 shared \u2192 environment stacks",
        "  5. deploy the workers (dependency order)",
        ""
      ].join("\n")
    );
  });
}

// src/commands/deploy.ts
function registerDeployCommand(program2) {
  program2.command("deploy").description("Deploy one app to an environment (same path previews use)").requiredOption("--app <name>", `one of: ${APPS.join(", ")}`).requiredOption("--env <slug>", "environment slug (dev, staging, prod, or a preview slug)").action(async (opts) => {
    if (!APPS.includes(opts.app)) {
      throw new Error(`Unknown app "${opts.app}". Expected one of: ${APPS.join(", ")}`);
    }
    const app = opts.app;
    logger.info("Deploying", { app, env: opts.env });
    await wranglerDeploy({ app, envSlug: opts.env });
    await putWorkerSecrets(app, `ice-nine-${app}-${opts.env}`, `apps/${app}`);
    logger.success("Deployed", { app, env: opts.env });
  });
}

// src/commands/evals-seed.ts
import { readFileSync, readdirSync } from "node:fs";
import { join as join2 } from "node:path";

// ../feedback/src/episode.ts
import { z } from "zod";
var agentMessageSchema = z.object({ role: z.string() }).passthrough();
var workspaceSeedFileSchema = z.object({ text: z.string().optional(), base64: z.string().optional() }).refine((f) => typeof f.text === "string" || typeof f.base64 === "string", {
  message: "workspace seed file needs text or base64"
});
var workspaceSeedSchema = z.object({
  files: z.record(z.string(), workspaceSeedFileSchema),
  truncated: z.boolean().optional(),
  totalBytes: z.number()
});
var chatEpisodeSchema = z.object({
  kind: z.literal("chat"),
  v: z.literal(2),
  history: z.array(agentMessageSchema),
  trigger: z.object({ text: z.string() }),
  model: z.string(),
  workspaceSeed: workspaceSeedSchema
});
var workflowEpisodeSchema = z.object({
  kind: z.literal("workflow"),
  v: z.literal(2),
  workflow: z.string(),
  payload: z.unknown(),
  model: z.string().optional(),
  workspaceSeed: workspaceSeedSchema
});
var episodeInputSchema = z.discriminatedUnion("kind", [chatEpisodeSchema, workflowEpisodeSchema]);
var v1ChatInputSchema = z.object({
  systemInstructions: z.unknown().optional(),
  inputMessages: z.array(z.unknown()),
  model: z.string()
});
function extractText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map(
      (part) => part && typeof part === "object" && "type" in part && part.type === "text" && typeof part.text === "string" ? part.text : ""
    ).filter((t) => t.length > 0).join("\n");
  }
  return "";
}
var EMPTY_WORKSPACE_SEED = { files: {}, totalBytes: 0 };
function normalizeEpisodeInput(input) {
  const v2 = episodeInputSchema.safeParse(input);
  if (v2.success) {
    return v2.data;
  }
  const hasKind = typeof input === "object" && input !== null && "kind" in input;
  if (!hasKind) {
    const v1 = v1ChatInputSchema.safeParse(input);
    if (v1.success) {
      const { inputMessages, model } = v1.data;
      let lastUserIdx = -1;
      for (let i = inputMessages.length - 1; i >= 0; i--) {
        const candidate = inputMessages[i];
        if (candidate && candidate.role === "user") {
          lastUserIdx = i;
          break;
        }
      }
      if (lastUserIdx === -1) {
        throw new Error(
          'normalizeEpisodeInput: v1 turn-shape has no role:"user" message to use as the trigger'
        );
      }
      const HISTORY_ROLES = /* @__PURE__ */ new Set(["user", "assistant", "toolResult"]);
      const history = inputMessages.slice(0, lastUserIdx).filter((m) => {
        const role = m?.role;
        return typeof role === "string" && HISTORY_ROLES.has(role);
      });
      const last = inputMessages[lastUserIdx];
      const trigger = { text: extractText(last?.content) };
      return {
        kind: "chat",
        v: 2,
        history,
        trigger,
        model,
        workspaceSeed: EMPTY_WORKSPACE_SEED
      };
    }
  }
  throw new Error(
    `normalizeEpisodeInput: unrecognized EpisodeInput shape: ${JSON.stringify(input).slice(0, 200)}`
  );
}

// ../feedback/src/curation.ts
async function seedGoldenFixturesBody(prisma, fixture) {
  const dataset = await prisma.dataset.upsert({
    where: { agentName_tier_name: { agentName: fixture.agentName, tier: "golden", name: fixture.name } },
    create: { agentName: fixture.agentName, tier: "golden", name: fixture.name },
    update: { version: { increment: 1 } }
  });
  await prisma.datasetItem.updateMany({
    where: { datasetId: dataset.id, status: "active" },
    data: { status: "retired" }
  });
  await prisma.datasetItem.createMany({
    data: fixture.items.map((i) => ({ datasetId: dataset.id, ...i }))
  });
  return fixture.items.length;
}
async function seedGoldenFixtures(prisma, fixture) {
  if (typeof prisma.$transaction === "function") {
    return prisma.$transaction((tx) => seedGoldenFixturesBody(tx, fixture));
  }
  return seedGoldenFixturesBody(prisma, fixture);
}

// src/commands/evals-seed.ts
function validateFixture(file, fixture) {
  const items = fixture.items.map((item, i) => {
    try {
      return { ...item, input: normalizeEpisodeInput(item.input) };
    } catch (err) {
      const parsed = episodeInputSchema.safeParse(item.input);
      const firstIssue = !parsed.success ? parsed.error.issues[0] : void 0;
      const detail = firstIssue ? `${firstIssue.path.join(".") || "<root>"}: ${firstIssue.message}` : err.message;
      throw new Error(`evals-seed: ${file} item[${i}] has an invalid EpisodeInput \u2014 ${detail}`);
    }
  });
  return { ...fixture, items };
}
async function evalsSeed(opts) {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const { PrismaClient: Client } = await import("@prisma/client");
  const prisma = new Client();
  try {
    for (const file of readdirSync(opts.fixtures).filter((f) => f.endsWith(".json"))) {
      const raw = JSON.parse(readFileSync(join2(opts.fixtures, file), "utf8"));
      const fixture = validateFixture(file, raw);
      const n = await seedGoldenFixtures(prisma, fixture);
      logger.success(`seeded ${n} items from ${file}`);
    }
  } finally {
    await prisma.$disconnect();
  }
}
function registerEvalsCommand(program2) {
  const cmd = program2.command("evals").description("Eval dataset helpers");
  cmd.command("seed").description("Upsert golden datasets from repo fixture files").requiredOption("--fixtures <dir>", "directory of *.json fixture files").action(async (opts) => {
    await evalsSeed(opts);
  });
}

// src/cli.ts
var program = new Command();
program.name("sdlc").description("Internal SDLC CLI for the Cloudflare-native template").version("0.0.0");
registerPreviewCommand(program);
registerGenerateWranglerEnvCommand(program);
registerDetectChangesCommand(program);
registerNeonCommand(program);
registerEnvCommand(program);
registerFetchClaudeTicketsCommand(program);
registerBootstrapCommand(program);
registerDeployCommand(program);
registerEvalsCommand(program);
program.parseAsync(process.argv).catch((err) => {
  logger.error("sdlc failed", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
