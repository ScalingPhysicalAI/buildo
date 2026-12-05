-- Two staff roles (SUPER_ADMIN, ADMIN), one team per collector, collector
-- bans/erasure, no annotations and no 2FA. Data-preserving: existing executives
-- become admins, in-review episodes go back to pending, and recordings can
-- no longer be cascade-deleted with their collector's account.

-- Roles: EXECUTIVE -> ADMIN in place; per-person rights and 2FA are gone
-- (staff sign in with email + password).
ALTER TYPE "StaffRole" RENAME VALUE 'EXECUTIVE' TO 'ADMIN';
ALTER TABLE "StaffUser" ALTER COLUMN "role" SET DEFAULT 'ADMIN';
ALTER TABLE "StaffUser" DROP COLUMN "canAnnotate", DROP COLUMN "canReview", DROP COLUMN "totpSecretEnc", DROP COLUMN "totpEnabledAt";
ALTER TABLE "StaffSession" DROP COLUMN "mfaPassed";

-- Teams. Drop grants that had already expired (dropping the column would
-- otherwise make them permanent), grants held by disabled accounts (their
-- collectors become unassigned, so the super admin sees them), and super
-- admins (they see everyone). Then a collector keeps only their newest team.
DELETE FROM "CollectorAssignment" WHERE "expiresAt" IS NOT NULL AND "expiresAt" <= now();
DELETE FROM "CollectorAssignment" a USING "StaffUser" s WHERE a."staffId" = s."id" AND (s."role" = 'SUPER_ADMIN' OR NOT s."active");
DELETE FROM "CollectorAssignment" a USING "CollectorAssignment" b
  WHERE a."collectorId" = b."collectorId" AND (a."createdAt" < b."createdAt" OR (a."createdAt" = b."createdAt" AND a."id" < b."id"));
DROP INDEX "CollectorAssignment_collectorId_idx";
DROP INDEX "CollectorAssignment_staffId_collectorId_key";
ALTER TABLE "CollectorAssignment" DROP COLUMN "expiresAt";
CREATE UNIQUE INDEX "CollectorAssignment_collectorId_key" ON "CollectorAssignment"("collectorId");
CREATE INDEX "CollectorAssignment_staffId_idx" ON "CollectorAssignment"("staffId");

-- Reviews: no per-episode allotment (the team decides), no IN_REVIEW state.
ALTER TABLE "EpisodeReview" DROP CONSTRAINT "EpisodeReview_assigneeId_fkey";
DROP INDEX "EpisodeReview_assigneeId_idx";
ALTER TABLE "EpisodeReview" DROP COLUMN "assigneeId";
UPDATE "EpisodeReview" SET "status" = 'PENDING' WHERE "status" = 'IN_REVIEW';
CREATE TYPE "ReviewStatus_new" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'NEEDS_RERECORD');
ALTER TABLE "EpisodeReview" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "EpisodeReview" ALTER COLUMN "status" TYPE "ReviewStatus_new" USING ("status"::text::"ReviewStatus_new");
ALTER TYPE "ReviewStatus" RENAME TO "ReviewStatus_old";
ALTER TYPE "ReviewStatus_new" RENAME TO "ReviewStatus";
DROP TYPE "ReviewStatus_old";
ALTER TABLE "EpisodeReview" ALTER COLUMN "status" SET DEFAULT 'PENDING';

-- Annotations and speech-to-text are removed.
DROP TABLE "EpisodeAnnotation";
DROP TABLE "SttProvider";
DROP TYPE "AnnotationSource";
DROP TYPE "SttProviderKind";

-- Collector accounts: ban / erase instead of delete; recordings outlive the account.
ALTER TABLE "User" ADD COLUMN "bannedAt" TIMESTAMP(3), ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "SkillCollectionSession" DROP CONSTRAINT "SkillCollectionSession_userId_fkey";
ALTER TABLE "SkillCollectionSession" ADD CONSTRAINT "SkillCollectionSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
