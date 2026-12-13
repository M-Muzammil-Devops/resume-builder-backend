-- Guest PDF tools: per-task rows for the daily guest quota (additive only; hashes, no personal data).
CREATE TABLE IF NOT EXISTS "PdfGuestEvent" (
    "id" TEXT NOT NULL,
    "deviceHash" TEXT NOT NULL,
    "ipHash" TEXT NOT NULL,
    "tool" TEXT NOT NULL,
    "files" INTEGER NOT NULL DEFAULT 1,
    "bytes" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "consumedAt" TIMESTAMP(3),
    CONSTRAINT "PdfGuestEvent_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "PdfGuestEvent_deviceHash_createdAt_idx" ON "PdfGuestEvent"("deviceHash", "createdAt");
CREATE INDEX IF NOT EXISTS "PdfGuestEvent_ipHash_createdAt_idx" ON "PdfGuestEvent"("ipHash", "createdAt");
CREATE INDEX IF NOT EXISTS "PdfGuestEvent_createdAt_idx" ON "PdfGuestEvent"("createdAt");
