-- CreateEnum
CREATE TYPE "RunKind" AS ENUM ('chat', 'workflow');

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('active', 'completed', 'errored');

-- CreateEnum
CREATE TYPE "ScoreTargetType" AS ENUM ('trace', 'evalResult');

-- CreateEnum
CREATE TYPE "ScoreSource" AS ENUM ('human', 'llmJudge', 'exactMatch');

-- CreateEnum
CREATE TYPE "CaseTier" AS ENUM ('production', 'golden');

-- CreateEnum
CREATE TYPE "ScoringMode" AS ENUM ('exactMatch', 'llmJudge');

-- CreateEnum
CREATE TYPE "CaseStatus" AS ENUM ('active', 'retired');

-- CreateEnum
CREATE TYPE "EvalTrigger" AS ENUM ('cron', 'pr', 'manual');

-- AlterTable
ALTER TABLE "users" ALTER COLUMN "id" DROP DEFAULT;

-- CreateTable
CREATE TABLE "agent_sessions" (
    "id" TEXT NOT NULL,
    "agent_name" TEXT NOT NULL,
    "kind" "RunKind" NOT NULL,
    "version_hash" TEXT NOT NULL,
    "git_sha" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "status" "SessionStatus" NOT NULL DEFAULT 'active',
    "started_at" TIMESTAMP(3) NOT NULL,
    "last_event_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "agent_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "agent_traces" (
    "id" UUID NOT NULL,
    "session_id" TEXT NOT NULL,
    "turn_id" TEXT NOT NULL,
    "index" INTEGER NOT NULL,
    "otel_trace_id" TEXT,
    "system_instructions" JSONB,
    "input_messages" JSONB NOT NULL,
    "output_messages" JSONB NOT NULL,
    "tokens_in" INTEGER,
    "tokens_out" INTEGER,
    "model" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "agent_traces_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "scores" (
    "id" UUID NOT NULL,
    "target_type" "ScoreTargetType" NOT NULL,
    "target_id" TEXT NOT NULL,
    "source" "ScoreSource" NOT NULL,
    "name" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "correction" JSONB,
    "comment" TEXT,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "scores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "datasets" (
    "id" UUID NOT NULL,
    "agent_name" TEXT NOT NULL,
    "tier" "CaseTier" NOT NULL,
    "name" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "datasets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dataset_items" (
    "id" UUID NOT NULL,
    "dataset_id" UUID NOT NULL,
    "source_trace_id" TEXT,
    "input" JSONB NOT NULL,
    "expected" JSONB NOT NULL,
    "scoring_mode" "ScoringMode" NOT NULL,
    "status" "CaseStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "dataset_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_runs" (
    "id" UUID NOT NULL,
    "trigger" "EvalTrigger" NOT NULL,
    "git_ref" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "eval_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "eval_results" (
    "id" UUID NOT NULL,
    "eval_run_id" UUID NOT NULL,
    "item_id" UUID NOT NULL,
    "output" JSONB NOT NULL,
    "tokens_in" INTEGER NOT NULL,
    "tokens_out" INTEGER NOT NULL,
    "model" TEXT NOT NULL,
    "pass" BOOLEAN NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "eval_results_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "agent_sessions_agent_name_started_at_idx" ON "agent_sessions"("agent_name", "started_at");

-- CreateIndex
CREATE INDEX "agent_traces_session_id_index_idx" ON "agent_traces"("session_id", "index");

-- CreateIndex
CREATE UNIQUE INDEX "agent_traces_session_id_turn_id_key" ON "agent_traces"("session_id", "turn_id");

-- CreateIndex
CREATE INDEX "scores_target_type_target_id_idx" ON "scores"("target_type", "target_id");

-- CreateIndex
CREATE UNIQUE INDEX "datasets_agent_name_tier_name_key" ON "datasets"("agent_name", "tier", "name");

-- CreateIndex
CREATE INDEX "eval_runs_started_at_idx" ON "eval_runs"("started_at");

-- CreateIndex
CREATE UNIQUE INDEX "eval_results_eval_run_id_item_id_key" ON "eval_results"("eval_run_id", "item_id");

-- AddForeignKey
ALTER TABLE "agent_traces" ADD CONSTRAINT "agent_traces_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "agent_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dataset_items" ADD CONSTRAINT "dataset_items_dataset_id_fkey" FOREIGN KEY ("dataset_id") REFERENCES "datasets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_results" ADD CONSTRAINT "eval_results_eval_run_id_fkey" FOREIGN KEY ("eval_run_id") REFERENCES "eval_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "eval_results" ADD CONSTRAINT "eval_results_item_id_fkey" FOREIGN KEY ("item_id") REFERENCES "dataset_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
