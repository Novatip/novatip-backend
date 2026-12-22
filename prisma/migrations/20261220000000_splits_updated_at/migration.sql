-- Add splitsUpdatedAt column to track when Creator.splits was last changed
ALTER TABLE "Creator" ADD COLUMN "splitsUpdatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Initialize splitsUpdatedAt to match updatedAt for existing creators
UPDATE "Creator" SET "splitsUpdatedAt" = "updatedAt";
