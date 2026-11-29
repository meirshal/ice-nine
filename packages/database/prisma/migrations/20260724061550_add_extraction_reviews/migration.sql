-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('pending', 'approved');

-- CreateTable
CREATE TABLE "extraction_reviews" (
    "id" UUID NOT NULL,
    "run_id" TEXT NOT NULL,
    "source_session_id" TEXT,
    "result" JSONB NOT NULL,
    "status" "ReviewStatus" NOT NULL DEFAULT 'pending',
    "corrections" JSONB,
    "decided_by" TEXT,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "extraction_reviews_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "extraction_reviews_status_created_at_idx" ON "extraction_reviews"("status", "created_at");
