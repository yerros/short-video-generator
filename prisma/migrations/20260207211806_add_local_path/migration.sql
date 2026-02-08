-- AlterTable
ALTER TABLE `VizardVideo` ADD COLUMN `localPath` VARCHAR(191) NULL;

-- CreateIndex
CREATE INDEX `VizardVideo_downloadStatus_idx` ON `VizardVideo`(`downloadStatus`);
