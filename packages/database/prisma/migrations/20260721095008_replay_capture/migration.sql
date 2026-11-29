-- AlterTable
ALTER TABLE "agent_sessions" ADD COLUMN     "payload" JSONB;

-- CreateTable
CREATE TABLE "workspace_snapshots" (
    "id" UUID NOT NULL,
    "session_id" TEXT NOT NULL,
    "turn_id" TEXT NOT NULL,
    "files" JSONB NOT NULL,
    "total_bytes" INTEGER NOT NULL,
    "content_hash" TEXT NOT NULL,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "workspace_snapshots_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "workspace_snapshots_session_id_created_at_idx" ON "workspace_snapshots"("session_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "workspace_snapshots_session_id_turn_id_key" ON "workspace_snapshots"("session_id", "turn_id");
