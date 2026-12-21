
-- CreateEnum
CREATE TYPE "ContactSearch" AS ENUM ('SEARCHING', 'DONE');

-- CreateEnum
CREATE TYPE "ContactKind" AS ENUM ('EMAIL', 'LINKEDIN');

-- AlterTable
ALTER TABLE "Job" ADD COLUMN     "contactSearch" "ContactSearch",
ADD COLUMN     "contactSearchAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "JobContact" (
    "id" TEXT NOT NULL,
    "jobId" TEXT NOT NULL,
    "kind" "ContactKind" NOT NULL,
    "value" TEXT NOT NULL,
    "name" TEXT,
    "role" TEXT,
    "source" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobContact_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "JobContact_jobId_value_key" ON "JobContact"("jobId", "value");

-- AddForeignKey
ALTER TABLE "JobContact" ADD CONSTRAINT "JobContact_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "Job"("id") ON DELETE CASCADE ON UPDATE CASCADE;

