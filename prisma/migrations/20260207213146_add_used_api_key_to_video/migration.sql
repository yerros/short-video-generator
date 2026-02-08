-- AlterTable
ALTER TABLE `YoutubeVideo` ADD COLUMN `vidzardAPIId` INTEGER NULL;

-- CreateIndex
CREATE INDEX `VidzardAPI_id_idx` ON `VidzardAPI`(`id`);

-- AddForeignKey
ALTER TABLE `YoutubeVideo` ADD CONSTRAINT `YoutubeVideo_vidzardAPIId_fkey` FOREIGN KEY (`vidzardAPIId`) REFERENCES `VidzardAPI`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
