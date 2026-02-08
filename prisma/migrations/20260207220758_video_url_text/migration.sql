-- AlterTable: videoUrl dan transcript terpotong di VARCHAR(191).
-- Ubah ke TEXT/LONGTEXT agar URL panjang (Key-Pair-Id dll) dan transcript utuh tersimpan.
ALTER TABLE `VizardVideo` MODIFY COLUMN `videoUrl` TEXT NOT NULL;
ALTER TABLE `VizardVideo` MODIFY COLUMN `transcript` LONGTEXT NOT NULL;
