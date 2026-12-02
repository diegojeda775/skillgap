-- AlterEnum
ALTER TYPE "JobSource" ADD VALUE 'DICE';
ALTER TYPE "JobSource" ADD VALUE 'WELLFOUND';

-- AlterTable
ALTER TABLE "FoundJob" ADD COLUMN "publisher" TEXT;

-- CreateTable
CREATE TABLE "JobBoard" (
    "id" TEXT NOT NULL,
    "source" "JobSource" NOT NULL,
    "boardToken" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobBoard_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "JobBoard_source_boardToken_key" ON "JobBoard"("source", "boardToken");
