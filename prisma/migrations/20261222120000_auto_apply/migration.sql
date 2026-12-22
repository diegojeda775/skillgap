-- CreateEnum
CREATE TYPE "ApplicationStatus" AS ENUM ('APPLYING', 'SUBMITTED', 'NEEDS_YOU', 'FAILED');

-- AlterEnum
ALTER TYPE "PipelineStep" ADD VALUE 'APPLY';

-- AlterTable
ALTER TABLE "JobPreferences" ADD COLUMN     "applicantName" TEXT,
ADD COLUMN     "autoApply" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "needsSponsorship" BOOLEAN,
ADD COLUMN     "noticePeriod" TEXT,
ADD COLUMN     "willingToRelocate" BOOLEAN,
ADD COLUMN     "workAuthorized" BOOLEAN;

-- CreateTable
CREATE TABLE "Application" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "status" "ApplicationStatus" NOT NULL DEFAULT 'APPLYING',
    "site" TEXT,
    "formUrl" TEXT,
    "message" TEXT,
    "answers" JSONB,
    "screenshot" BYTEA,
    "submittedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Application_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Application_jobId_key" ON "Application"("jobId");

-- CreateIndex
CREATE INDEX "Application_userId_createdAt_idx" ON "Application"("userId", "createdAt");

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Application" ADD CONSTRAINT "Application_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

