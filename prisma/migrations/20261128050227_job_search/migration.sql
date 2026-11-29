-- CreateEnum
CREATE TYPE "JobSource" AS ENUM ('JSEARCH', 'GREENHOUSE', 'LEVER', 'ASHBY');

-- CreateEnum
CREATE TYPE "FoundJobStatus" AS ENUM ('NEW', 'ADDED', 'DISMISSED');

-- CreateEnum
CREATE TYPE "SearchRunStatus" AS ENUM ('RUNNING', 'COMPLETE', 'FAILED');

-- AlterEnum
ALTER TYPE "JobStage" ADD VALUE 'FOUND';

-- AlterEnum
ALTER TYPE "PipelineStep" ADD VALUE 'FIT';

-- CreateTable
CREATE TABLE "JobPreferences" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "experienceYears" INTEGER NOT NULL DEFAULT 0,
    "areas" JSONB NOT NULL DEFAULT '[]',
    "maxYearsRequired" INTEGER,
    "remote" BOOLEAN NOT NULL DEFAULT true,
    "onsite" BOOLEAN NOT NULL DEFAULT false,
    "city" TEXT,
    "radiusMiles" INTEGER,
    "minSalary" INTEGER,
    "excludeWords" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "autoAddScore" INTEGER NOT NULL DEFAULT 75,
    "autoSearch" BOOLEAN NOT NULL DEFAULT true,
    "lastRunAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JobPreferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "WatchedCompany" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "source" "JobSource" NOT NULL,
    "boardToken" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WatchedCompany_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FoundJob" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "area" TEXT,
    "source" "JobSource" NOT NULL,
    "externalId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "company" TEXT,
    "location" TEXT,
    "isRemote" BOOLEAN NOT NULL DEFAULT false,
    "url" TEXT,
    "description" TEXT NOT NULL,
    "postedAt" TIMESTAMP(3),
    "salary" TEXT,
    "yearsRequired" INTEGER,
    "fitScore" INTEGER,
    "fitReason" TEXT,
    "status" "FoundJobStatus" NOT NULL DEFAULT 'NEW',
    "jobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FoundJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SearchRun" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "SearchRunStatus" NOT NULL DEFAULT 'RUNNING',
    "fetched" INTEGER NOT NULL DEFAULT 0,
    "kept" INTEGER NOT NULL DEFAULT 0,
    "scored" INTEGER NOT NULL DEFAULT 0,
    "added" INTEGER NOT NULL DEFAULT 0,
    "apiCalls" INTEGER NOT NULL DEFAULT 0,
    "warnings" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "error" TEXT,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "SearchRun_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "JobPreferences_userId_key" ON "JobPreferences"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "WatchedCompany_userId_source_boardToken_key" ON "WatchedCompany"("userId", "source", "boardToken");

-- CreateIndex
CREATE INDEX "FoundJob_userId_status_createdAt_idx" ON "FoundJob"("userId", "status", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "FoundJob_userId_source_externalId_key" ON "FoundJob"("userId", "source", "externalId");

-- CreateIndex
CREATE INDEX "SearchRun_userId_startedAt_idx" ON "SearchRun"("userId", "startedAt");

-- AddForeignKey
ALTER TABLE "JobPreferences" ADD CONSTRAINT "JobPreferences_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "WatchedCompany" ADD CONSTRAINT "WatchedCompany_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FoundJob" ADD CONSTRAINT "FoundJob_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "FoundJob" ADD CONSTRAINT "FoundJob_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SearchRun" ADD CONSTRAINT "SearchRun_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
