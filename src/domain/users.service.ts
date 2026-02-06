import { prisma } from "../config/prisma";

export class UsersService {
    static async byTelegram(telegramId: string, username?: string) {
        return prisma.user.upsert({
            where: { telegramId },
            update: { username },
            create: { telegramId, username },
        });
    }

    static async byDiscord(discordId: string, username?: string) {
        return prisma.user.upsert({
            where: { discordId },
            update: { username },
            create: { discordId, username },
        });
    }
}
