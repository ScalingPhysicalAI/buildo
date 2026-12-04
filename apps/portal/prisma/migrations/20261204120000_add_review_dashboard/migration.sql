-- CreateEnum
CREATE TYPE "StaffRole" AS ENUM ('SUPER_ADMIN', 'EXECUTIVE');

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'IN_REVIEW', 'APPROVED', 'REJECTED', 'NEEDS_RERECORD');

-- CreateEnum
CREATE TYPE "AnnotationSource" AS ENUM ('MANUAL', 'BROWSER_SPEECH', 'PROVIDER');

-- CreateEnum
CREATE TYPE "SttProviderKind" AS ENUM ('OPENAI_COMPATIBLE', 'DEEPGRAM');

-- CreateTable
CREATE TABLE "StaffUser" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "passwordHash" TEXT NOT NULL,
    "role" "StaffRole" NOT NULL DEFAULT 'EXECUTIVE',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "canAnnotate" BOOLEAN NOT NULL DEFAULT true,
    "canReview" BOOLEAN NOT NULL DEFAULT true,
    "totpSecretEnc" TEXT,
    "totpEnabledAt" TIMESTAMP(3),
    "mustChangePassword" BOOLEAN NOT NULL DEFAULT true,
    "lastLoginAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "StaffUser_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffSession" (
    "id" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "mfaPassed" BOOLEAN NOT NULL DEFAULT false,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "StaffSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CollectorAssignment" (
    "id" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "collectorId" TEXT NOT NULL,
    "grantedById" TEXT,
    "expiresAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CollectorAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DevicePair" (
    "id" TEXT NOT NULL,
    "pairNumber" INTEGER NOT NULL,
    "label" TEXT,
    "glassesKeyEnc" TEXT,
    "glovesKeyEnc" TEXT,
    "glassesFingerprint" TEXT,
    "glovesFingerprint" TEXT,
    "issuedToUserId" TEXT,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DevicePair_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EpisodeReview" (
    "id" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "status" "ReviewStatus" NOT NULL DEFAULT 'PENDING',
    "assigneeId" TEXT,
    "reviewerId" TEXT,
    "note" TEXT,
    "qualityScore" INTEGER,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EpisodeReview_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "EpisodeAnnotation" (
    "id" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "startMs" INTEGER NOT NULL,
    "endMs" INTEGER NOT NULL,
    "text" TEXT NOT NULL,
    "label" TEXT,
    "source" "AnnotationSource" NOT NULL DEFAULT 'MANUAL',
    "providerName" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EpisodeAnnotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SttProvider" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "SttProviderKind" NOT NULL,
    "baseUrl" TEXT,
    "model" TEXT,
    "apiKeyEnc" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SttProvider_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "StaffAuditLog" (
    "id" TEXT NOT NULL,
    "staffId" TEXT,
    "action" TEXT NOT NULL,
    "targetType" TEXT,
    "targetId" TEXT,
    "ip" TEXT,
    "detail" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StaffAuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "StaffUser_email_key" ON "StaffUser"("email");

-- CreateIndex
CREATE UNIQUE INDEX "StaffSession_tokenHash_key" ON "StaffSession"("tokenHash");

-- CreateIndex
CREATE INDEX "StaffSession_staffId_idx" ON "StaffSession"("staffId");

-- CreateIndex
CREATE INDEX "CollectorAssignment_collectorId_idx" ON "CollectorAssignment"("collectorId");

-- CreateIndex
CREATE UNIQUE INDEX "CollectorAssignment_staffId_collectorId_key" ON "CollectorAssignment"("staffId", "collectorId");

-- CreateIndex
CREATE UNIQUE INDEX "DevicePair_pairNumber_key" ON "DevicePair"("pairNumber");

-- CreateIndex
CREATE UNIQUE INDEX "EpisodeReview_collectionId_key" ON "EpisodeReview"("collectionId");

-- CreateIndex
CREATE INDEX "EpisodeReview_assigneeId_idx" ON "EpisodeReview"("assigneeId");

-- CreateIndex
CREATE INDEX "EpisodeReview_status_idx" ON "EpisodeReview"("status");

-- CreateIndex
CREATE INDEX "EpisodeAnnotation_collectionId_startMs_idx" ON "EpisodeAnnotation"("collectionId", "startMs");

-- CreateIndex
CREATE UNIQUE INDEX "SttProvider_name_key" ON "SttProvider"("name");

-- CreateIndex
CREATE INDEX "StaffAuditLog_staffId_createdAt_idx" ON "StaffAuditLog"("staffId", "createdAt");

-- CreateIndex
CREATE INDEX "StaffAuditLog_action_createdAt_idx" ON "StaffAuditLog"("action", "createdAt");

-- CreateIndex
CREATE INDEX "StaffAuditLog_targetType_targetId_idx" ON "StaffAuditLog"("targetType", "targetId");

-- AddForeignKey
ALTER TABLE "StaffSession" ADD CONSTRAINT "StaffSession_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "StaffUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectorAssignment" ADD CONSTRAINT "CollectorAssignment_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "StaffUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CollectorAssignment" ADD CONSTRAINT "CollectorAssignment_grantedById_fkey" FOREIGN KEY ("grantedById") REFERENCES "StaffUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EpisodeReview" ADD CONSTRAINT "EpisodeReview_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "StaffUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EpisodeReview" ADD CONSTRAINT "EpisodeReview_reviewerId_fkey" FOREIGN KEY ("reviewerId") REFERENCES "StaffUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "EpisodeAnnotation" ADD CONSTRAINT "EpisodeAnnotation_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "StaffUser"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "StaffAuditLog" ADD CONSTRAINT "StaffAuditLog_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "StaffUser"("id") ON DELETE SET NULL ON UPDATE CASCADE;

