import { prisma } from "../config/prisma";
import { logger } from "./logger";

export class DatabaseUtils {
    /**
     * Очистить всю базу данных
     */
    static async clearDatabase() {
        logger.warn("Clearing entire database...");

        try {
            // Удаляем в правильном порядке (из-за foreign keys)
            await prisma.accountLink.deleteMany({});
            await prisma.tempAuth.deleteMany({});
            await prisma.user.deleteMany({});

            logger.info("✅ Database cleared successfully!");
            return true;
        } catch (error) {
            logger.error("Failed to clear database:", error);
            return false;
        }
    }

    /**
     * Получить статистику базы данных
     */
    static async getStats() {
        try {
            const users = await prisma.user.count();
            const links = await prisma.accountLink.count();
            const tempAuths = await prisma.tempAuth.count();

            return {
                users,
                links,
                tempAuths,
                total: users + links + tempAuths
            };
        } catch (error) {
            logger.error("Failed to get database stats:", error);
            return null;
        }
    }

    /**
     * Удалить устаревшие временные коды (старше 10 минут)
     */
    static async cleanupExpiredTempAuth() {
        try {
            const tenMinutesAgo = new Date(Date.now() - 10 * 60 * 1000);

            const result = await prisma.tempAuth.deleteMany({
                where: {
                    createdAt: {
                        lt: tenMinutesAgo
                    }
                }
            });

            if (result.count > 0) {
                logger.info(`🗑️ Deleted ${result.count} expired temp auth codes`);
            }

            return result.count;
        } catch (error) {
            logger.error("Failed to cleanup expired temp auth:", error);
            return 0;
        }
    }

    /**
     * Список всех пользователей
     */
    static async listUsers() {
        try {
            const users = await prisma.user.findMany({
                orderBy: { createdAt: 'desc' }
            });

            return users;
        } catch (error) {
            logger.error("Failed to list users:", error);
            return [];
        }
    }

    /**
     * Список всех привязок
     */
    static async listAccountLinks() {
        try {
            const links = await prisma.accountLink.findMany({
                orderBy: { id: 'desc' },
            });

            return links;
        } catch (error) {
            logger.error("Failed to list account links:", error);
            return [];
        }
    }

    /**
     * Удалить привязки по Telegram ID
     */
    static async removeLinksByTelegramId(telegramId: string) {
        try {
            const result = await prisma.accountLink.deleteMany({
                where: {
                    telegramChatId: telegramId
                }
            });

            logger.info(`🗑️ Deleted ${result.count} links for Telegram user ${telegramId}`);
            return result.count;
        } catch (error) {
            logger.error("Failed to remove links by Telegram ID:", error);
            return 0;
        }
    }

    /**
     * Удалить привязки по Discord ID
     */
    static async removeLinksByDiscordId(discordId: string) {
        try {
            // Находим пользователя
            const user = await prisma.user.findFirst({
                where: { discordId }
            });

            if (!user) {
                return 0;
            }

            const result = await prisma.accountLink.deleteMany({
                where: {
                    userId: user.id
                }
            });

            logger.info(`🗑️ Deleted ${result.count} links for Discord user ${discordId}`);
            return result.count;
        } catch (error) {
            logger.error("Failed to remove links by Discord ID:", error);
            return 0;
        }
    }
}
