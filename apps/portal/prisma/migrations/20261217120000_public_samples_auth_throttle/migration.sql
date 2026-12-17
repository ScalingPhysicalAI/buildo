-- Public samples are picked by a Looni super admin (no longer decided by
-- what the uploading app sends), and auth attempts are recorded for rate
-- limiting. Additive only: no existing data changes.

-- AlterTable
ALTER TABLE "SkillCollectionSession" ADD COLUMN     "publicSampleAt" TIMESTAMP(3),
ADD COLUMN     "publicSampleById" TEXT;

-- CreateTable
CREATE TABLE "AuthAttempt" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuthAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AuthAttempt_kind_key_createdAt_idx" ON "AuthAttempt"("kind", "key", "createdAt");

-- CreateIndex
CREATE INDEX "AuthAttempt_createdAt_idx" ON "AuthAttempt"("createdAt");

-- CreateIndex
CREATE INDEX "SkillCollectionSession_publicSampleAt_idx" ON "SkillCollectionSession"("publicSampleAt");

