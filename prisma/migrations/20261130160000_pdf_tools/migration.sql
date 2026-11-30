-- PDF Tools Batch A: per-task usage rows for the hourly Free/Pro caps (additive only).
CREATE TABLE IF NOT EXISTS "PdfToolEvent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "files" INTEGER NOT NULL DEFAULT 1,
    "bytes" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PdfToolEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "PdfToolEvent_userId_tool_createdAt_idx" ON "PdfToolEvent"("userId", "tool", "createdAt");
CREATE INDEX IF NOT EXISTS "PdfToolEvent_createdAt_idx" ON "PdfToolEvent"("createdAt");
DO $$ BEGIN
  ALTER TABLE "PdfToolEvent" ADD CONSTRAINT "PdfToolEvent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
