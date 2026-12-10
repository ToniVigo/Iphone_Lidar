-- AddColumn
ALTER TABLE "Zone" ADD COLUMN "captureSource" TEXT NOT NULL DEFAULT 'WEB_UPLOAD';

-- CreateTable
CREATE TABLE "ReconstructionJob" (
    "id" TEXT NOT NULL,
    "zoneId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "progressPct" INTEGER NOT NULL DEFAULT 0,
    "stage" TEXT NOT NULL DEFAULT 'En cola',
    "frameCount" INTEGER NOT NULL DEFAULT 0,
    "voxelSizeM" DOUBLE PRECISION NOT NULL DEFAULT 0.025,
    "inputPrefixKey" TEXT NOT NULL,
    "resultAssetId" TEXT,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "ReconstructionJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ZoneDetectedInstance" (
    "id" TEXT NOT NULL,
    "zoneId" TEXT NOT NULL,
    "jobId" TEXT,
    "instanceTrackId" INTEGER NOT NULL,
    "className" TEXT NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "frameCount" INTEGER NOT NULL DEFAULT 1,
    "voxelCount" INTEGER NOT NULL DEFAULT 1,
    "centroidX" DOUBLE PRECISION NOT NULL,
    "centroidY" DOUBLE PRECISION NOT NULL,
    "centroidZ" DOUBLE PRECISION NOT NULL,
    "boundingBox" JSONB NOT NULL,
    "colorHex" TEXT NOT NULL DEFAULT '#22d3ee',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ZoneDetectedInstance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ReconstructionJob_zoneId_status_idx" ON "ReconstructionJob"("zoneId", "status");

-- CreateIndex
CREATE INDEX "ZoneDetectedInstance_zoneId_idx" ON "ZoneDetectedInstance"("zoneId");

-- AddForeignKey
ALTER TABLE "ReconstructionJob" ADD CONSTRAINT "ReconstructionJob_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "Zone"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ZoneDetectedInstance" ADD CONSTRAINT "ZoneDetectedInstance_zoneId_fkey" FOREIGN KEY ("zoneId") REFERENCES "Zone"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ZoneDetectedInstance" ADD CONSTRAINT "ZoneDetectedInstance_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "ReconstructionJob"("id") ON DELETE SET NULL ON UPDATE CASCADE;