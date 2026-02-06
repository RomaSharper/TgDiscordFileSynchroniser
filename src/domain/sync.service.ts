import { prisma } from "../config/prisma";

export class SyncService {
    static async fromTelegram(params: { userId: string; fileUrl: string; sendToDiscord: (channelId: string, url: string) => Promise<void>; }) {
        const links = await prisma.accountLink.findMany({
            where: {
                telegramChatId: params.userId,
                discordChannelId: { not: null },
            },
        });

        for (const link of links) {
            await params.sendToDiscord(link.discordChannelId!, params.fileUrl);
        }
    }

    static async fromDiscord(params: { userId: string; fileUrl: string; sendToTelegram: (chatId: string, url: string) => Promise<void>; }) {
        const links = await prisma.accountLink.findMany({
            where: {
                telegramChatId: { not: null },
                discordChannelId: params.userId,
            },
        });

        for (const link of links) {
            await params.sendToTelegram(link.telegramChatId!, params.fileUrl);
        }
    }
}
