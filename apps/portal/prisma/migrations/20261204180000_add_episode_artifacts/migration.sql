-- CreateEnum
CREATE TYPE "ArtifactStatus" AS ENUM ('PENDING', 'PROCESSING', 'READY', 'FAILED', 'NO_KEY');

-- CreateTable
CREATE TABLE "EpisodeArtifact" (
    "collectionId" TEXT NOT NULL,
    "status" "ArtifactStatus" NOT NULL DEFAULT 'PENDING',
    "manifestUrl" TEXT,
    "glassesPair" INTEGER,
    "frameCount" INTEGER,
    "gloveSamples" INTEGER,
    "error" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "startedAt" TIMESTAMP(3),
    "processedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EpisodeArtifact_pkey" PRIMARY KEY ("collectionId")
);

-- CreateIndex
CREATE INDEX "EpisodeArtifact_status_idx" ON "EpisodeArtifact"("status");

