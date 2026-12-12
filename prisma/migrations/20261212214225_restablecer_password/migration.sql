-- AlterTable
ALTER TABLE "Usuario" ADD COLUMN     "resetHash" TEXT,
ADD COLUMN     "resetVence" TIMESTAMP(3),
ADD COLUMN     "sesionVersion" INTEGER NOT NULL DEFAULT 0;
