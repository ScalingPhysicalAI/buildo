-- Public samples per dashboard: Looni and Starforge super admins each pick
-- what their own public samples page shows. Additive: the old
-- SkillCollectionSession.publicSampleAt columns stay (unused) until a later
-- release, and any picks already made are carried over as Looni picks
-- (only Looni super admins could pick before this).

-- CreateTable
CREATE TABLE "PublicSample" (
    "id" TEXT NOT NULL,
    "dashboard" "Dashboard" NOT NULL,
    "collectionId" TEXT NOT NULL,
    "pickedById" TEXT NOT NULL,
    "pickedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PublicSample_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PublicSample_dashboard_pickedAt_idx" ON "PublicSample"("dashboard", "pickedAt");

-- CreateIndex
CREATE UNIQUE INDEX "PublicSample_dashboard_collectionId_key" ON "PublicSample"("dashboard", "collectionId");

-- AddForeignKey
ALTER TABLE "PublicSample" ADD CONSTRAINT "PublicSample_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "SkillCollectionSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Carry over existing picks
INSERT INTO "PublicSample" ("id", "dashboard", "collectionId", "pickedById", "pickedAt")
SELECT 'ps_' || md5(s."id"), 'LOONI', s."id", COALESCE(s."publicSampleById", ''), s."publicSampleAt"
FROM "SkillCollectionSession" s
WHERE s."publicSampleAt" IS NOT NULL;
