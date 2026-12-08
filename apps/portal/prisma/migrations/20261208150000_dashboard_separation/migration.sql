-- Looni and Starforge dashboards on one database: staff, teams, reviews and
-- the audit log get a "dashboard" owner. Existing rows become LOONI, so the
-- Looni dashboard keeps everything it has. Additive except the old
-- single-column unique indexes, replaced by per-dashboard ones.

-- CreateEnum
CREATE TYPE "Dashboard" AS ENUM ('LOONI', 'STARFORGE');

-- DropIndex
DROP INDEX "CollectorAssignment_collectorId_key";

-- DropIndex
DROP INDEX "EpisodeReview_collectionId_key";

-- DropIndex
DROP INDEX "StaffUser_email_key";

-- AlterTable
ALTER TABLE "CollectorAssignment" ADD COLUMN     "dashboard" "Dashboard" NOT NULL DEFAULT 'LOONI';

-- AlterTable
ALTER TABLE "EpisodeReview" ADD COLUMN     "dashboard" "Dashboard" NOT NULL DEFAULT 'LOONI';

-- AlterTable
ALTER TABLE "StaffAuditLog" ADD COLUMN     "dashboard" "Dashboard" NOT NULL DEFAULT 'LOONI';

-- AlterTable
ALTER TABLE "StaffUser" ADD COLUMN     "dashboard" "Dashboard" NOT NULL DEFAULT 'LOONI';

-- CreateIndex
CREATE UNIQUE INDEX "CollectorAssignment_dashboard_collectorId_key" ON "CollectorAssignment"("dashboard", "collectorId");

-- CreateIndex
CREATE UNIQUE INDEX "EpisodeReview_dashboard_collectionId_key" ON "EpisodeReview"("dashboard", "collectionId");

-- CreateIndex
CREATE INDEX "StaffAuditLog_dashboard_createdAt_idx" ON "StaffAuditLog"("dashboard", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "StaffUser_dashboard_email_key" ON "StaffUser"("dashboard", "email");

