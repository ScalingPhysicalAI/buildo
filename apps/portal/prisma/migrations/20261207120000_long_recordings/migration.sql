-- Long (up to multi-hour) recordings.
-- sizeBytes: Int overflowed past 2 GB (about one hour of recording).
ALTER TABLE "SkillCollectionSession" ALTER COLUMN "sizeBytes" SET DATA TYPE DOUBLE PRECISION;
-- Per-file uploads (no zip): [{ name, url, size }].
ALTER TABLE "SkillCollectionSession" ADD COLUMN "rawFiles" JSONB;
-- Resumable processing of long episodes.
ALTER TABLE "EpisodeArtifact" ADD COLUMN "progress" DOUBLE PRECISION;
ALTER TABLE "EpisodeArtifact" ADD COLUMN "stateUrl" TEXT;
