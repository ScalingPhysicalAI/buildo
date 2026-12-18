-- Saved microphone subtitles, so a transcript is made once per recording
-- instead of again on every viewing. Additive only.

-- CreateTable
CREATE TABLE "EpisodeTranscript" (
    "id" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "side" TEXT NOT NULL,
    "task" TEXT NOT NULL,
    "language" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "chunks" JSONB NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "EpisodeTranscript_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EpisodeTranscript_collectionId_side_task_key" ON "EpisodeTranscript"("collectionId", "side", "task");

-- AddForeignKey
ALTER TABLE "EpisodeTranscript" ADD CONSTRAINT "EpisodeTranscript_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "SkillCollectionSession"("id") ON DELETE CASCADE ON UPDATE CASCADE;

