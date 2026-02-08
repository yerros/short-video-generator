-- AlterTable
ALTER TABLE `YoutubeVideo` ADD COLUMN `vizardProjectId` INTEGER NULL;

-- CreateTable
CREATE TABLE `VizardVideo` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `videoId` VARCHAR(191) NOT NULL,
    `projectId` INTEGER NOT NULL,
    `videoUrl` VARCHAR(191) NOT NULL,
    `videoMsDuration` INTEGER NOT NULL,
    `title` VARCHAR(191) NOT NULL,
    `transcript` VARCHAR(191) NOT NULL,
    `viralScore` VARCHAR(191) NOT NULL,
    `viralReason` VARCHAR(191) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,
    `youtubeVideoId` INTEGER NULL,
    `vidzardAPIId` INTEGER NULL,

    INDEX `VizardVideo_videoId_idx`(`videoId`),
    INDEX `VizardVideo_projectId_idx`(`projectId`),
    INDEX `VizardVideo_youtubeVideoId_idx`(`youtubeVideoId`),
    INDEX `VizardVideo_vidzardAPIId_idx`(`vidzardAPIId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `VizardVideo` ADD CONSTRAINT `VizardVideo_youtubeVideoId_fkey` FOREIGN KEY (`youtubeVideoId`) REFERENCES `YoutubeVideo`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `VizardVideo` ADD CONSTRAINT `VizardVideo_vidzardAPIId_fkey` FOREIGN KEY (`vidzardAPIId`) REFERENCES `VidzardAPI`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;
