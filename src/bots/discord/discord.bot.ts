import {
    REST,
    Colors,
    Client,
    Routes,
    Events,
    ButtonStyle,
    EmbedBuilder,
    ButtonBuilder,
    ComponentType,
    ActionRowBuilder,
    GatewayIntentBits,
    ApplicationCommandType,
    ApplicationCommandOptionType
} from "discord.js";
import { UsersService } from "../../domain/users.service";
import { telegramBot } from "../telegram/telegram.bot";
import { env } from "../../config/env";
import { logger } from "../../utils/logger";
import { prisma } from "../../config/prisma";
import { InputFile } from "grammy";
import { MediaProcessor, type MediaInfo } from "../../utils/media";
import { VideoAnalyzer } from "../../utils/video-analyzer";
import { getTenorDirectUrl } from "../../utils/tenor";

export const discordClient = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.MessageContent,
        GatewayIntentBits.DirectMessages,
        GatewayIntentBits.GuildMessageReactions,
    ],
});

// ==================== РЕГИСТРАЦИЯ SLASH-КОМАНД ====================
export const registerCommands = async () => {
    try {
        if (!discordClient.user) {
            logger.warn('Bot not ready for command registration');
            return;
        }

        const commands = [
            {
                name: 'menu',
                description: 'Главное меню бота',
                type: ApplicationCommandType.ChatInput
            },
            {
                name: 'help',
                description: 'Полная справка по командам',
                type: ApplicationCommandType.ChatInput
            },
            {
                name: 'stats',
                description: 'Статистика бота и пользователя',
                type: ApplicationCommandType.ChatInput
            },
            {
                name: 'links',
                description: 'Мои привязанные аккаунты',
                type: ApplicationCommandType.ChatInput
            },
            {
                name: 'connect_telegram',
                description: 'Привязать Telegram аккаунт',
                type: ApplicationCommandType.ChatInput,
                options: [
                    {
                        name: 'code',
                        description: '6-значный код из Telegram',
                        type: ApplicationCommandOptionType.String,
                        required: true,
                        min_length: 6,
                        max_length: 6
                    }
                ]
            },
            {
                name: 'test_sync',
                description: 'Тест синхронизации медиа',
                type: ApplicationCommandType.ChatInput
            }
        ];

        const rest = new REST({ version: '10' }).setToken(env.discordBotToken);

        await rest.put(
            Routes.applicationCommands(discordClient.user.id),
            { body: commands },
        );

        await rest.put(
            Routes.applicationGuildCommands(discordClient.user.id, "1042455553659654214"),
            { body: commands },
        );

        logger.info(`✅ Slash-commands successfully registered for bot "${discordClient.user.tag}"!`);
    } catch (error) {
        logger.error('❌ Error registering commands:', error);
        throw error;
    }
};

// ==================== ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ====================
function determineMediaType(attachment: any): 'animation' | 'video' | 'photo' | 'document' | 'audio' | 'voice' {
    const url = attachment.url.toLowerCase();
    const name = attachment.name?.toLowerCase() || '';
    const contentType = attachment.contentType?.toLowerCase() || '';

    // Проверяем голосовые сообщения и аудио
    if (contentType.includes('audio') ||
        name.match(/\.(mp3|wav|ogg|flac|m4a|opus)$/) ||
        url.match(/\.(mp3|wav|ogg|flac|m4a|opus)/)) {
        return 'audio';
    }

    // Проверяем голосовые сообщения Discord
    if (name.includes('voice-message') || contentType.includes('audio/ogg')) {
        return 'voice';
    }

    // Проверяем по content type
    if (contentType.includes('gif') || name.endsWith('.gif') || url.includes('.gif')) {
        return 'animation';
    }

    // Проверяем видео
    if (contentType.includes('video') ||
        name.match(/\.(mp4|webm|mov|avi|mkv|flv|wmv)$/) ||
        url.match(/\.(mp4|webm|mov|avi|mkv|flv|wmv)/)) {
        return 'video';
    }

    // Проверяем изображения
    if (contentType.includes('image') ||
        name.match(/\.(jpg|jpeg|png|webp|bmp|tiff)$/) ||
        url.match(/\.(jpg|jpeg|png|webp|bmp|tiff)/)) {
        return 'photo';
    }

    return 'document';
}

async function safeInteraction(interaction: any, callback: Function, timeout = 10000) {
    const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Interaction timeout')), timeout)
    );

    try {
        await Promise.race([callback(), timeoutPromise]);
    } catch (error) {
        if (error instanceof Error && error.message === 'Interaction timeout') {
            logger.warn('Interaction timeout exceeded');
            if (interaction.isRepliable() && !interaction.replied) {
                await interaction.reply({
                    content: '⏰ Время обработки истекло. Попробуйте еще раз.',
                    ephemeral: true
                }).catch(() => { });
            }
        } else {
            throw error;
        }
    }
}

function extractGifUrl(content: string): string | null {
    // Ищем URL в сообщении
    const urlRegex = /(https?:\/\/[^\s]+\.gif)/i;
    const match = content.match(urlRegex);
    return match ? match[0] : null;
}

// ==================== ОБРАБОТКА SLASH-КОМАНД И КНОПОК ====================
discordClient.on(Events.InteractionCreate, async (interaction) => {
    // Обработка slash-команд
    if (interaction.isChatInputCommand()) {
        const userId = interaction.user.id;
        const userTag = interaction.user.tag;
        const channelId = interaction.channelId;

        await safeInteraction(interaction, async () => {
            if (!interaction.isRepliable()) return;

            // Немедленный ответ для предотвращения timeout
            await interaction.deferReply({ ephemeral: interaction.commandName !== 'test_sync' });

            switch (interaction.commandName) {
                case 'menu':
                    await showMainMenu(interaction, userTag);
                    break;

                case 'help':
                    await showHelp(interaction, userTag);
                    break;

                case 'stats':
                    await showStats(interaction, userId, userTag);
                    break;

                case 'links':
                    await showLinks(interaction, userId, userTag);
                    break;

                case 'connect_telegram':
                    const code = interaction.options.getString('code', true);
                    await handleTelegramConnection(interaction, userId, channelId, userTag, code);
                    break;

                case 'test_sync':
                    await handleTestSync(interaction, userId, userTag);
                    break;

                default:
                    await interaction.editReply({
                        content: '❌ Неизвестная команда. Используйте `/help` для списка команд.'
                    });
            }
        }).catch(async (error) => {
            logger.error(`Error handling command ${interaction.commandName}:`, error);
            if (interaction.isRepliable() && !interaction.replied) {
                await interaction.editReply({
                    content: '❌ Произошла ошибка при выполнении команды.'
                }).catch(() => { });
            }
        });
        return;
    }

    // Обработка кнопок
    if (interaction.isButton()) {
        try {
            await safeInteraction(interaction, async () => {
                const userId = interaction.user.id;
                const userTag = interaction.user.tag;

                // Немедленный ответ для кнопок
                await interaction.deferReply({ ephemeral: true });

                switch (interaction.customId) {
                    // Кнопки главного меню
                    case 'connect_telegram_menu':
                        await interaction.editReply({
                            content: '🔗 **Для привязки Telegram:**\n\n1. Открой Telegram бота @gifs_collection_bot\n2. Нажми "🔗 Привязать Discord"\n3. Используй код здесь: `/connect_telegram <код>`\n\nКод действителен 10 минут!'
                        });
                        break;

                    case 'view_stats_menu':
                        await showStats(interaction, userId, userTag);
                        break;

                    case 'get_help_menu':
                        await showHelp(interaction, userTag);
                        break;

                    // Кнопки статистики
                    case 'refresh_stats':
                        await showStats(interaction, userId, userTag);
                        break;

                    case 'view_my_links':
                        await showLinks(interaction, userId, userTag);
                        break;

                    case 'back_to_menu':
                        await showMainMenu(interaction, userTag);
                        break;

                    // Кнопки помощи
                    case 'quick_connect':
                        await interaction.editReply({
                            content: '🚀 **Быстрая привязка:**\n\n1. Открой @gifs_collection_bot в Telegram\n2. Используй команду `/connect`\n3. Введи код в Discord: `/connect_telegram КОД`'
                        });
                        break;

                    case 'test_sync':
                        await handleTestSync(interaction, userId, userTag);
                        break;

                    // Кнопки списка привязок
                    case 'add_new_link':
                        await interaction.editReply({
                            content: '🔗 **Новая привязка:**\n\n1. Открой Telegram бота @gifs_collection_bot\n2. Нажми "🔗 Привязать Discord"\n3. Используй код здесь: `/connect_telegram <код>`\n\nКод действителен 10 минут!'
                        });
                        break;

                    case 'refresh_links':
                        await showLinks(interaction, userId, userTag);
                        break;

                    case 'back_to_stats':
                        await showStats(interaction, userId, userTag);
                        break;

                    // Кнопки успешной привязки
                    case 'send_test_media':
                        await handleTestMediaFromButton(interaction, userId, userTag);
                        break;

                    case 'view_my_links_now':
                        await showLinks(interaction, userId, userTag);
                        break;

                    case 'get_tutorial':
                        await showHelp(interaction, userTag);
                        break;

                    default:
                        logger.warn(`Unknown button interaction: ${interaction.customId}`);
                        await interaction.editReply({
                            content: '❌ Неизвестное действие. Кнопка может быть устаревшей.'
                        });
                }
            });
        } catch (error) {
            logger.error(`Error handling button interaction ${interaction.customId}:`, error);

            // Если кнопка устарела (сообщение старее 15 минут)
            if (error instanceof Error && (
                error.message.includes('unknown interaction') ||
                error.message.includes('Interaction timeout')
            )) {
                if (interaction.isRepliable()) {
                    try {
                        await interaction.reply({
                            content: '⚠️ Эти кнопки устарели. Используй команду `/links` для получения актуального списка.',
                            ephemeral: true
                        }).catch(() => { });
                    } catch { }
                }
            } else {
                if (interaction.isRepliable()) {
                    try {
                        await interaction.reply({
                            content: '❌ Произошла ошибка при обработке кнопки.',
                            ephemeral: true
                        }).catch(() => { });
                    } catch { }
                }
            }
        }
        return;
    }
});

// ==================== ОСНОВНЫЕ ОБРАБОТЧИКИ ====================
discordClient.on(Events.ClientReady, async () => {
    logger.info(`✅ Discord bot logged in as ${discordClient.user?.tag}`);
    logger.info(`📊 Serving ${discordClient.guilds.cache.size} guilds`);

    process.once('SIGINT', () => discordClient.destroy());
    process.once('SIGTERM', () => discordClient.destroy());

    // Установка статуса бота
    discordClient.user?.setActivity({
        name: 'синхронизация медиа 🎬',
        type: 3 // WATCHING
    });

    // Регистрируем команды после логина
    setTimeout(async () => {
        try {
            await registerCommands();
        } catch (error) {
            logger.warn('Command registration failed, but bot is running', error);
        }
    }, 2000);
});

// Сохранение обработки префиксных команд для обратной совместимости
discordClient.on(Events.MessageCreate, async (message) => {
    if (message.author.bot) return;

    const userId = message.author.id;
    const channelId = message.channel.id;
    const userTag = message.author.tag;

    // Префиксные команды
    if (message.content === '/menu' || message.content === '!menu') {
        await showMainMenu(message, userTag);
        return;
    }

    if (message.content === '/help' || message.content === '!help') {
        await showHelp(message, userTag);
        return;
    }

    if (message.content === '/stats' || message.content === '!stats') {
        await showStats(message, userId, userTag);
        return;
    }

    if (message.content === '/links' || message.content === '!links') {
        await showLinks(message, userId, userTag);
        return;
    }

    // Привязка Telegram через префикс
    if (message.content.startsWith("/connect_telegram") || message.content.startsWith("!connect_telegram")) {
        const args = message.content.split(" ");
        if (args.length < 2) {
            const errorEmbed = new EmbedBuilder()
                .setColor(Colors.Red)
                .setTitle('❌ Ошибка')
                .setDescription('Использование: `/connect_telegram <код>`\n\nКод получаешь в Telegram через бота @gifs_collection_bot')
                .setFooter({ text: 'Код состоит из 6 цифр' });

            await message.reply({ embeds: [errorEmbed] });
            return;
        }
        const code = args[1];
        await handleTelegramConnection(message, userId, channelId, userTag, code);
        return;
    }

    // Самый приоритетный: если есть вложения GIF
    if (message.attachments.size > 0) {
        const hasGifAttachment = Array.from(message.attachments.values()).some(
            (attachment: any) =>
                attachment.contentType?.includes('gif') ||
                attachment.name?.endsWith('.gif') ||
                attachment.url?.includes('.gif')
        );

        if (hasGifAttachment) {
            await handleGifFromFavorite(message, userId, userTag);
            return;
        }

        // Если есть другие вложения
        await handleMediaAttachments(message, userId, userTag);
        return;
    }

    // Затем проверяем ссылки на GIF в тексте или embeds
    const hasGifLink = message.content?.includes('.gif') ||
        message.content?.includes('tenor.com') ||
        message.content?.includes('giphy.com') ||
        message.embeds.some(embed =>
            embed.url?.includes('.gif') ||
            embed.thumbnail?.url?.includes('.gif') ||
            embed.image?.url?.includes('.gif')
        );

    if (hasGifLink) {
        await handleGifFromFavorite(message, userId, userTag);
        return;
    }
});

// ==================== УПРОЩЕННАЯ ОБРАБОТКА GIF ИЗ ИЗБРАННОГО ====================
async function handleGifFromFavorite(message: any, userId: string, userTag: string) {
    try {
        // Получаем привязанные аккаунты
        const userInDb = await prisma.user.findFirst({
            where: { discordId: userId },
            include: {
                accountLinks: {
                    where: { telegramChatId: { not: null } }
                }
            }
        });

        if (!userInDb || userInDb.accountLinks.length === 0) {
            const noLinksEmbed = new EmbedBuilder()
                .setColor(Colors.Orange)
                .setTitle('⚠️ Нет привязанных Telegram аккаунтов')
                .setDescription('Для отправки гифок нужна привязка к Telegram')
                .addFields({
                    name: 'Как привязать?',
                    value: 'Используй `/connect_telegram <код>`\nКод получаешь в @gifs_collection_bot'
                });

            await message.reply({ embeds: [noLinksEmbed] });
            return;
        }

        // Создаем статусное сообщение
        const processingEmbed = new EmbedBuilder()
            .setColor(Colors.Blue)
            .setTitle('⏳ Обработка медиа...')
            .setDescription('Анализирую сообщение на наличие GIF')
            .setFooter({ text: 'Пожалуйста, подожди' })
            .setTimestamp();

        const statusMessage = await message.reply({ embeds: [processingEmbed] });

        try {
            // Способ 1: Если есть вложения (самый надежный способ)
            if (message.attachments.size > 0) {
                logger.info(`Found ${message.attachments.size} attachments`);

                // Обрабатываем первое вложение
                const attachment = message.attachments.first();

                // Проверяем, что это GIF
                if (attachment.contentType?.includes('gif') ||
                    attachment.name?.endsWith('.gif') ||
                    attachment.url?.includes('.gif')) {

                    await processDiscordAttachment(attachment, statusMessage, userTag, userInDb);
                    return;
                }
            }

            // Способ 2: Ищем прямые ссылки на GIF
            // Извлекаем URL GIF
            const gifUrls = extractAllGifUrls(message);

            if (gifUrls.length === 0) {
                // ... обработка ошибки ...
                return;
            }

            // Обрабатываем Tenor URLs
            const processedUrls = await Promise.all(
                gifUrls.map(async (url) => {
                    if (url.includes('tenor.com/view/')) {
                        // Пробуем получить прямую ссылку через API
                        const directUrl = await getTenorDirectUrl(url);
                        return directUrl || url;
                    }
                    return url;
                })
            );

            // Фильтруем null значения
            const validUrls = processedUrls.filter(url => url !== null) as string[];

            logger.info(`Processed ${validUrls.length} GIF URLs`);

            // Пробуем скачать каждый GIF по очереди
            let downloadedBuffer: Buffer | null = null;
            let workingUrl = '';

            for (const gifUrl of validUrls) {
                try {
                    logger.info(`Trying to download from: ${gifUrl}`);
                    const buffer = await downloadGifWithRetry(gifUrl);
                    if (buffer && buffer.length > 100) {
                        downloadedBuffer = buffer;
                        workingUrl = gifUrl;
                        logger.info(`Successfully downloaded GIF from: ${gifUrl}`);
                        break;
                    }
                } catch (error) {
                    logger.warn(`Failed to download from ${gifUrl}:`, error);
                    continue;
                }
            }

            if (!downloadedBuffer) {
                throw new Error('Не удалось скачать ни один GIF файл');
            }

            // Проверяем размер
            const sizeMB = downloadedBuffer.length / 1024 / 1024;
            if (sizeMB > 50) {
                throw new Error(`GIF слишком большой: ${sizeMB.toFixed(2)} MB (макс. 50 MB)`);
            }

            // Определяем источник
            let sourceType = 'Неизвестно';
            if (workingUrl.includes('cdn.discordapp.com')) sourceType = 'Discord CDN';
            else if (workingUrl.includes('tenor.com')) sourceType = 'Tenor';
            else if (workingUrl.includes('giphy.com')) sourceType = 'Giphy';
            else if (workingUrl.includes('.gif')) sourceType = 'Прямая ссылка';

            // Обновляем статус
            const sendingEmbed = new EmbedBuilder()
                .setColor(Colors.Purple)
                .setTitle('📤 Отправка в Telegram...')
                .setDescription(`Источник: ${sourceType}`)
                .addFields(
                    {
                        name: '📏 Размер',
                        value: `${sizeMB.toFixed(2)} MB`,
                        inline: true
                    },
                    {
                        name: '👤 Отправитель',
                        value: userTag,
                        inline: true
                    },
                    {
                        name: '🎯 Получателей',
                        value: `${userInDb.accountLinks.length}`,
                        inline: true
                    }
                );

            await statusMessage.edit({ embeds: [sendingEmbed] });

            // Отправляем в Telegram
            let sentCount = 0;
            const failedTelegramIds: string[] = [];

            for (const link of userInDb.accountLinks) {
                if (link.telegramChatId) {
                    try {
                        const fileName = `gif_${Date.now()}.gif`;
                        const file = new InputFile(downloadedBuffer, fileName);
                        const caption = `🔄 GIF из Discord\n👤 От: ${userTag}\n💬 Канал: ${message.channel.name || 'неизвестно'}`;

                        // Пробуем как анимацию
                        await telegramBot.api.sendAnimation(link.telegramChatId, file, {
                            caption: caption,
                            parse_mode: "HTML"
                        });

                        sentCount++;
                        logger.info(`GIF sent to Telegram ${link.telegramChatId}`);

                    } catch (telegramError: any) {
                        logger.error(`Failed to send to Telegram ${link.telegramChatId}:`, telegramError);
                        failedTelegramIds.push(link.telegramChatId);
                    }
                }
            }

            // Результат
            const resultEmbed = new EmbedBuilder()
                .setColor(sentCount > 0 ? Colors.Green : Colors.Red)
                .setTitle(sentCount > 0 ? '✅ GIF отправлен!' : '❌ Ошибка отправки')
                .setDescription(sentCount > 0 ?
                    `GIF отправлен в ${sentCount} чат(ов)` :
                    'Не удалось отправить GIF')
                .addFields(
                    {
                        name: '📁 Источник',
                        value: sourceType,
                        inline: true
                    },
                    {
                        name: '📏 Размер',
                        value: `${sizeMB.toFixed(2)} MB`,
                        inline: true
                    },
                    {
                        name: '🎯 Доставлено',
                        value: `${sentCount}/${userInDb.accountLinks.length}`,
                        inline: true
                    }
                );

            if (failedTelegramIds.length > 0 && failedTelegramIds.length < 5) {
                resultEmbed.addFields({
                    name: '⚠️ Ошибки',
                    value: `Не удалось отправить в ${failedTelegramIds.length} чат(ов)`,
                    inline: false
                });
            }

            await statusMessage.edit({ embeds: [resultEmbed] });

        } catch (error: any) {
            logger.error(`Failed to process GIF:`, error);

            const errorEmbed = new EmbedBuilder()
                .setColor(Colors.Red)
                .setTitle('❌ Ошибка обработки GIF')
                .setDescription(error.message || 'Неизвестная ошибка')
                .addFields(
                    {
                        name: '💡 Что делать?',
                        value: '• Добавь GIF как вложение файла (перетащи файл)\n• Используй прямую ссылку на GIF\n• Убедись что ссылка не устарела',
                        inline: false
                    },
                    {
                        name: '📎 Лучший способ',
                        value: 'Просто перетащи GIF файл в чат Discord',
                        inline: false
                    }
                );

            await statusMessage.edit({ embeds: [errorEmbed] });
        }

    } catch (error) {
        logger.error(`Error in handleGifFromFavorite:`, error);

        const errorEmbed = new EmbedBuilder()
            .setColor(Colors.Red)
            .setTitle('❌ Критическая ошибка')
            .setDescription('Произошла ошибка при обработке GIF')
            .addFields({
                name: 'Технические детали',
                value: `\`\`\`${error instanceof Error ? error.message.substring(0, 100) : 'Неизвестная ошибка'}\`\`\``
            });

        await message.reply({ embeds: [errorEmbed] });
    }
}

// ==================== ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ====================

/**
 * Извлекает все возможные ссылки на GIF из сообщения
 */
function extractAllGifUrls(message: any): string[] {
    const urls: string[] = [];

    // 1. Ищем в тексте сообщения
    const textUrls = message.content.match(/https?:\/\/[^\s]+/gi) || [];
    urls.push(...textUrls.filter((url: string) =>
        url.includes('.gif') ||
        url.includes('tenor.com') ||
        url.includes('giphy.com')
    ));

    // 2. Ищем в embeds
    message.embeds.forEach((embed: any) => {
        if (embed.url && (embed.url.includes('.gif') || embed.url.includes('tenor.com') || embed.url.includes('giphy.com'))) {
            urls.push(embed.url);
        }
        if (embed.thumbnail?.url && embed.thumbnail.url.includes('.gif')) {
            urls.push(embed.thumbnail.url);
        }
        if (embed.image?.url && embed.image.url.includes('.gif')) {
            urls.push(embed.image.url);
        }
    });

    // Удаляем дубликаты
    return [...new Set(urls)];
}

/**
 * Обрабатывает Discord вложение (самый надежный способ)
 */
async function processDiscordAttachment(attachment: any, statusMessage: any, userTag: string, userInDb: any) {
    try {
        const downloadingEmbed = new EmbedBuilder()
            .setColor(Colors.Gold)
            .setTitle('📥 Скачиваю вложение...')
            .setDescription(`Файл: ${attachment.name || 'GIF файл'}`)
            .addFields(
                {
                    name: '👤 Отправитель',
                    value: userTag,
                    inline: true
                },
                {
                    name: '📏 Размер',
                    value: attachment.size ? `${(attachment.size / 1024 / 1024).toFixed(2)} MB` : 'Неизвестно',
                    inline: true
                }
            );

        await statusMessage.edit({ embeds: [downloadingEmbed] });

        // Скачиваем вложение
        const response = await fetch(attachment.url);
        if (!response.ok) {
            throw new Error(`Ошибка загрузки: ${response.status} ${response.statusText}`);
        }

        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        // Проверяем размер
        const sizeMB = buffer.length / 1024 / 1024;
        if (sizeMB > 50) {
            throw new Error(`Файл слишком большой: ${sizeMB.toFixed(2)} MB (макс. 50 MB)`);
        }

        // Отправляем в Telegram
        let sentCount = 0;
        const failedTelegramIds: string[] = [];

        const sendingEmbed = new EmbedBuilder()
            .setColor(Colors.Purple)
            .setTitle('📤 Отправка в Telegram...')
            .setDescription(`Вложение: ${attachment.name || 'GIF файл'}`)
            .addFields({
                name: '🎯 Получателей',
                value: `${userInDb.accountLinks.length}`,
                inline: true
            });

        await statusMessage.edit({ embeds: [sendingEmbed] });

        for (const link of userInDb.accountLinks) {
            if (link.telegramChatId) {
                try {
                    const fileName = attachment.name || `gif_${Date.now()}.gif`;
                    const file = new InputFile(buffer, fileName);
                    const caption = `🔄 GIF из Discord\n👤 От: ${userTag}\n💬 Канал: ${statusMessage.channel.name || 'неизвестно'}`;

                    await telegramBot.api.sendAnimation(link.telegramChatId, file, {
                        caption: caption,
                        parse_mode: "HTML"
                    });

                    sentCount++;
                    logger.info(`Attachment sent to Telegram ${link.telegramChatId}`);

                } catch (telegramError: any) {
                    logger.error(`Failed to send to Telegram ${link.telegramChatId}:`, telegramError);
                    failedTelegramIds.push(link.telegramChatId);
                }
            }
        }

        // Результат
        const resultEmbed = new EmbedBuilder()
            .setColor(sentCount > 0 ? Colors.Green : Colors.Red)
            .setTitle(sentCount > 0 ? '✅ Вложение отправлено!' : '❌ Ошибка отправки')
            .setDescription(sentCount > 0 ?
                `Файл отправлен в ${sentCount} чат(ов)` :
                'Не удалось отправить файл')
            .addFields(
                {
                    name: '📁 Файл',
                    value: attachment.name || 'GIF файл',
                    inline: true
                },
                {
                    name: '📏 Размер',
                    value: `${sizeMB.toFixed(2)} MB`,
                    inline: true
                },
                {
                    name: '🎯 Доставлено',
                    value: `${sentCount}/${userInDb.accountLinks.length}`,
                    inline: true
                }
            );

        if (failedTelegramIds.length > 0) {
            resultEmbed.addFields({
                name: '⚠️ Ошибки',
                value: `Не удалось отправить в ${failedTelegramIds.length} чат(ов)`,
                inline: false
            });
        }

        await statusMessage.edit({ embeds: [resultEmbed] });

    } catch (error: any) {
        logger.error('Error processing Discord attachment:', error);
        throw error;
    }
}

/**
 * Скачивает GIF с повторными попытками и обработкой ошибок
 */
async function downloadGifWithRetry(gifUrl: string, maxRetries = 3): Promise<Buffer | null> {
    for (let attempt = 1; attempt <= maxRetries; attempt++) {
        try {
            logger.info(`Download attempt ${attempt}/${maxRetries}: ${gifUrl}`);

            const buffer = await downloadGifImproved(gifUrl);
            if (buffer && buffer.length > 100) {
                return buffer;
            }

            logger.warn(`Download attempt ${attempt} returned empty or small buffer`);

        } catch (error: any) {
            logger.warn(`Download attempt ${attempt} failed:`, error.message);

            if (attempt < maxRetries) {
                // Ждем перед повторной попыткой
                await new Promise(resolve => setTimeout(resolve, 1000 * attempt));
            }
        }
    }

    return null;
}

/**
 * Улучшенная функция скачивания GIF
 */
async function downloadGifImproved(gifUrl: string): Promise<Buffer | null> {
    try {
        // Если это Tenor URL, сначала получаем прямую ссылку через API
        if (gifUrl.includes('tenor.com')) {
            logger.info(`Detected Tenor URL, getting direct link...`);
            const directUrl = await getTenorDirectUrl(gifUrl);

            if (directUrl) {
                logger.info(`Using direct Tenor URL: ${directUrl}`);
                gifUrl = directUrl;
            } else {
                logger.warn(`Failed to get direct Tenor URL, trying fallback...`);
                // Fallback: пробуем извлечь ID и создать прямую ссылку
                const idMatch = gifUrl.match(/-(\d+)$/);
                if (idMatch) {
                    const tenorId = idMatch[1];
                    const fallbackUrl = `https://media.tenor.com/${tenorId}/AAA.gif`;
                    logger.info(`Using fallback URL: ${fallbackUrl}`);
                    gifUrl = fallbackUrl;
                }
            }
        }

        const headers: Record<string, string> = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': 'image/gif,image/webp,image/apng,image/*,*/*;q=0.8',
            'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
            'Referer': 'https://discord.com/',
            'DNT': '1'
        };

        // Для медиа-домена Tenor
        if (gifUrl.includes('media.tenor.com')) {
            headers['Referer'] = 'https://tenor.com/';
            headers['Origin'] = 'https://tenor.com';
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 15000);

        logger.info(`Downloading GIF from: ${gifUrl}`);
        const response = await fetch(gifUrl, {
            headers,
            signal: controller.signal,
            redirect: 'follow'
        });

        clearTimeout(timeoutId);

        if (!response.ok) {
            logger.error(`HTTP ${response.status}: ${response.statusText} for ${gifUrl}`);
            return null;
        }

        const contentType = response.headers.get('content-type');
        const contentLength = response.headers.get('content-length');

        logger.info(`Download response: Type=${contentType}, Size=${contentLength}`);

        // Проверяем что это изображение, а не HTML
        if (contentType && contentType.includes('text/html')) {
            logger.warn('Received HTML instead of image');
            return null;
        }

        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        // Проверяем что файл не пустой и не слишком маленький
        if (buffer.length < 100) {
            logger.warn('File is too small or empty');
            return null;
        }

        // Проверяем первые байты файла
        const firstBytes = buffer.toString('ascii', 0, 20);
        if (firstBytes.includes('<html') || firstBytes.includes('<!DOCTYPE')) {
            logger.warn('File appears to be HTML, not GIF');
            return null;
        }

        // Проверяем что это GIF (первые 6 байт должны быть "GIF89a" или "GIF87a")
        const gifSignature = buffer.toString('ascii', 0, 6);
        if (!gifSignature.startsWith('GIF')) {
            logger.warn(`File is not a valid GIF: ${gifSignature}`);
            // Но все равно возвращаем, может быть это webp или другой формат
        }

        logger.info(`Successfully downloaded: ${(buffer.length / 1024).toFixed(2)} KB`);
        return buffer;

    } catch (error: any) {
        logger.error(`Failed to download GIF: ${error.message}`);

        if (error.name === 'AbortError') {
            logger.error('Download timeout');
        }

        return null;
    }
}

/**
 * Получает прямую ссылку на GIF из Tenor
 */
async function getDirectTenorGifUrl(tenorUrl: string): Promise<string | null> {
    try {
        // Извлекаем ID из Tenor URL
        const idMatch = tenorUrl.match(/gif-(\d+)/) || tenorUrl.match(/-(\d+)$/);
        if (!idMatch) {
            return null;
        }

        const tenorId = idMatch[1];

        // Пробуем несколько форматов прямых ссылок
        const possibleUrls = [
            `https://media.tenor.com/${tenorId}/AAA.gif`,
            `https://c.tenor.com/${tenorId}/AAA.gif`,
            `https://t.rtr.xyz/${tenorId}/200.gif`,
        ];

        // Проверяем какую ссылку можно загрузить
        for (const url of possibleUrls) {
            try {
                const testResponse = await fetch(url, { method: 'HEAD' });
                if (testResponse.ok) {
                    logger.info(`Found working Tenor direct URL: ${url}`);
                    return url;
                }
            } catch (e) {
                continue;
            }
        }

        return null;

    } catch (error) {
        logger.warn('Error getting direct Tenor URL:', error);
        return null;
    }
}

// ==================== ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ====================

/**
 * Извлекает все возможные ссылки на GIF из сообщения
 */
function extractGifUrlsFromMessage(message: any): string[] {
    const urls: string[] = [];

    // 1. Ищем в тексте сообщения
    const textUrls = message.content.match(/https?:\/\/[^\s]+/gi) || [];
    urls.push(...textUrls.filter((url: string) =>
        url.includes('giphy.com') ||
        url.includes('tenor.com') ||
        url.includes('.gif')
    ));

    // 2. Ищем в embeds (гифки из избранного)
    message.embeds.forEach((embed: any) => {
        // URL embed
        if (embed.url && (embed.url.includes('.gif') || embed.url.includes('giphy.com') || embed.url.includes('tenor.com'))) {
            urls.push(embed.url);
        }
        // Thumbnail
        if (embed.thumbnail?.url && embed.thumbnail.url.includes('.gif')) {
            urls.push(embed.thumbnail.url);
        }
        // Image
        if (embed.image?.url && embed.image.url.includes('.gif')) {
            urls.push(embed.image.url);
        }
        // Video
        if (embed.video?.url && embed.video.url.includes('.gif')) {
            urls.push(embed.video.url);
        }
    });

    // Удаляем дубликаты
    return [...new Set(urls)];
}

/**
 * Получает прямую ссылку на GIF файл
 */
async function resolveGifUrl(url: string): Promise<string | null> {
    try {
        logger.info(`Resolving GIF URL: ${url}`);

        // 1. Если это прямая ссылка Discord на GIF файл
        if ((url.includes('cdn.discordapp.com') || url.includes('media.discordapp.net')) && url.includes('.gif')) {
            logger.info(`Detected Discord CDN GIF: ${url}`);
            return url;
        }

        // 2. Если это уже прямая ссылка на GIF
        if (url.includes('.gif') && !url.includes('?')) {
            return url;
        }

        // 3. Если это TENOR ссылка - используем API
        if (url.includes('tenor.com')) {
            logger.info(`Detected Tenor URL, using API`);
            const tenorGifUrl = await getTenorGifUrl(url);
            if (tenorGifUrl) {
                logger.info(`Got GIF from Tenor API: ${tenorGifUrl}`);
                return tenorGifUrl;
            }
        }

        // 4. Если это GIPHY ссылка
        if (url.includes('giphy.com')) {
            logger.info(`Detected Giphy URL`);
            const giphyGifUrl = await getGiphyGifUrl(url);
            if (giphyGifUrl) {
                logger.info(`Got GIF from Giphy: ${giphyGifUrl}`);
                return giphyGifUrl;
            }
        }

        // 5. Для других ссылок проверяем HEAD запросом
        try {
            logger.info(`Testing URL with HEAD request: ${url}`);
            const response = await fetch(url, {
                method: 'HEAD',
                headers: {
                    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
                }
            });

            const contentType = response.headers.get('content-type');
            const contentLength = response.headers.get('content-length');

            logger.info(`HEAD response: Status=${response.status}, Type=${contentType}, Size=${contentLength}`);

            if (response.ok) {
                // Если это GIF
                if (contentType?.includes('image/gif')) {
                    return url;
                }

                // Если это другой тип изображения
                if (contentType?.includes('image/')) {
                    logger.warn(`URL is image but not GIF: ${contentType}`);
                    return url; // Все равно пробуем скачать
                }
            }

        } catch (headError) {
            logger.warn(`HEAD request failed:`, headError);
        }

        // 6. Если ничего не помогло, возвращаем оригинальный URL
        logger.warn(`Could not resolve GIF URL, returning original: ${url}`);
        return url;

    } catch (error) {
        logger.error(`Failed to resolve GIF URL: ${url}`, error);
        return null;
    }
}

/**
 * Получает GIF URL через Tenor API
 */
async function getTenorGifUrl(tenorUrl: string): Promise<string | null> {
    try {
        // Извлекаем ID из Tenor URL
        // Пример: https://tenor.com/ru/view/diddy-gif-17016178581900615398
        const idMatch = tenorUrl.match(/gif-(\d+)/) || tenorUrl.match(/-(\d+)$/);
        if (!idMatch) {
            logger.warn(`Could not extract ID from Tenor URL: ${tenorUrl}`);
            return null;
        }

        const tenorId = idMatch[1];
        logger.info(`Tenor ID extracted: ${tenorId} from ${tenorUrl}`);

        // Используем Tenor API
        const apiKey = env.tenorApiKey || 'LIVDSRZULELA'; // Публичный демо ключ
        const apiUrl = `https://g.tenor.com/v1/gifs?ids=${tenorId}&key=${apiKey}&media_filter=minimal`;

        logger.info(`Calling Tenor API: ${apiUrl}`);
        const response = await fetch(apiUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
            }
        });

        if (!response.ok) {
            throw new Error(`Tenor API error: ${response.status} ${response.statusText}`);
        }

        const data = await response.json() as any;
        logger.debug(`Tenor API response:`, JSON.stringify(data, null, 2));

        if (!data.results || data.results.length === 0) {
            logger.warn(`No results from Tenor API for ID: ${tenorId}`);
            return null;
        }

        const gifData = data.results[0];

        // Получаем самую маленькую версию GIF (быстрее загружается)
        const media = gifData.media[0];
        if (!media) {
            logger.warn(`No media in Tenor API response`);
            return null;
        }

        // От большего к меньшему
        const gifUrl = media.gif?.url || media.mediumgif?.url || media.tinygif?.url || media.nanogif?.url;

        if (!gifUrl) {
            logger.warn(`No GIF URL found in Tenor API response`);
            return null;
        }

        logger.info(`Got GIF URL from Tenor API: ${gifUrl}`);
        return gifUrl;

    } catch (error) {
        logger.error(`Tenor API error for URL ${tenorUrl}:`, error);

        // Fallback: пробуем прямую ссылку
        try {
            const idMatch = tenorUrl.match(/gif-(\d+)/) || tenorUrl.match(/-(\d+)$/);
            if (idMatch) {
                const tenorId = idMatch[1];
                const fallbackUrl = `https://media.tenor.com/${tenorId}/AAA.gif`;
                logger.info(`Using fallback URL: ${fallbackUrl}`);
                return fallbackUrl;
            }
        } catch (fallbackError) {
            logger.error(`Fallback also failed:`, fallbackError);
        }

        return null;
    }
}

/**
 * Получает GIF URL через Giphy (если нужно)
 */
async function getGiphyGifUrl(giphyUrl: string): Promise<string | null> {
    try {
        // Извлекаем ID из Giphy URL
        const match = giphyUrl.match(/giphy\.com\/media\/([^\/]+)/);
        if (match) {
            const gifId = match[1];
            return `https://media.giphy.com/media/${gifId}/giphy.gif`;
        }

        return null;
    } catch (error) {
        logger.error(`Giphy URL error:`, error);
        return null;
    }
}

/**
 * Скачивает GIF файл по URL с обработкой различных источников
 */
async function downloadGif(gifUrl: string): Promise<Buffer | null> {
    try {
        logger.info(`Downloading GIF from: ${gifUrl}`);

        // Добавляем заголовки для обхода ограничений
        const headers: Record<string, string> = {
            'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            'Accept': 'image/gif,image/*,*/*;q=0.8',
            'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
            'Referer': 'https://discord.com/',
            'DNT': '1'
        };

        const response = await fetch(gifUrl, {
            headers,
            // Увеличиваем таймаут для больших файлов
            signal: AbortSignal.timeout(30000) // 30 секунд
        });

        const contentType = response.headers.get('content-type');
        const contentLength = response.headers.get('content-length');
        const contentDisposition = response.headers.get('content-disposition');

        logger.info(`Download response: Type=${contentType}, Size=${contentLength}, Disposition=${contentDisposition}`);

        // Проверяем тип контента
        if (contentType && !contentType.includes('image/') && !contentType.includes('application/octet-stream')) {
            logger.warn(`Unexpected content type: ${contentType}`);
            // Все равно пробуем скачать, может быть это все равно GIF
        }

        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        // Проверяем, что файл не пустой
        if (buffer.length === 0) {
            throw new Error('Downloaded file is empty');
        }

        logger.info(`Successfully downloaded GIF: ${(buffer.length / 1024).toFixed(2)} KB`);
        return buffer;

    } catch (error: any) {
        logger.error(`Failed to download GIF from ${gifUrl}:`, error);

        // Пробуем альтернативный метод для Discord CDN
        if (gifUrl.includes('cdn.discordapp.com')) {
            try {
                return await downloadFromDiscordCdn(gifUrl);
            } catch (fallbackError) {
                logger.error(`Fallback also failed:`, fallbackError);
            }
        }

        return null;
    }
}

/**
 * Специальная функция для скачивания из Discord CDN
 */
async function downloadFromDiscordCdn(url: string): Promise<Buffer | null> {
    try {
        logger.info(`Using Discord CDN fallback for: ${url}`);

        // Пробуем разные варианты URL
        const urlsToTry = [
            url,
            url.split('?')[0], // Без параметров
            url.replace('cdn.discordapp.com', 'media.discordapp.net'), // Альтернативный домен
            url.replace(/\.gif\?.*/, '.gif'), // Только расширение
        ];

        for (const testUrl of urlsToTry) {
            try {
                const response = await fetch(testUrl, {
                    headers: {
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                        'Accept': 'image/*',
                    }
                });

                if (response.ok) {
                    const arrayBuffer = await response.arrayBuffer();
                    const buffer = Buffer.from(arrayBuffer);

                    // Проверяем что это действительно GIF
                    if (buffer.length > 0 && buffer.toString('ascii', 0, 3) === 'GIF') {
                        logger.info(`Fallback succeeded with URL: ${testUrl}`);
                        return buffer;
                    }
                }
            } catch (e) {
                continue;
            }
        }

        return null;

    } catch (error) {
        logger.error(`Discord CDN fallback failed:`, error);
        return null;
    }
}

// ==================== ФУНКЦИИ БОТА ====================

// Главное меню
async function showMainMenu(context: any, userTag: string) {
    const isInteraction = context.isRepliable?.();
    const reply = isInteraction ? context.editReply.bind(context) : context.reply.bind(context);

    const embed = new EmbedBuilder()
        .setColor(Colors.Blurple)
        .setTitle('🎬 Media Sync Bot — Главное меню')
        .setDescription('Синхронизация медиа между Discord и Telegram')
        .setThumbnail(discordClient.user?.displayAvatarURL() || null)
        .addFields(
            {
                name: '🚀 Быстрый старт',
                value: '1. Привяжи Telegram через кнопку ниже\n2. Отправляй медиафайлы в канал\n3. Наслаждайся синхронизацией!',
                inline: false
            },
            {
                name: '📱 Основные команды',
                value: '`/menu` - Это меню\n`/help` - Полная справка\n`/stats` - Статистика\n`/links` - Мои привязки\n`/connect_telegram` - Привязка Telegram',
                inline: true
            },
            {
                name: '📁 Поддерживаемые форматы',
                value: '• GIF (анимированные)\n• Видео MP4\n• Фото JPEG/PNG\n• Аудио MP3/WAV\n• Голосовые сообщения',
                inline: true
            }
        )
        .setFooter({
            text: `Приветствуем, ${userTag}!`,
            iconURL: isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL()
        })
        .setTimestamp();

    const row = new ActionRowBuilder<ButtonBuilder>()
        .addComponents(
            new ButtonBuilder()
                .setCustomId('connect_telegram_menu')
                .setLabel('Привязать Telegram')
                .setStyle(ButtonStyle.Primary)
                .setEmoji('🔗'),
            new ButtonBuilder()
                .setCustomId('view_stats_menu')
                .setLabel('Статистика')
                .setStyle(ButtonStyle.Secondary)
                .setEmoji('📊'),
            new ButtonBuilder()
                .setCustomId('get_help_menu')
                .setLabel('Помощь')
                .setStyle(ButtonStyle.Secondary)
                .setEmoji('❓'),
            new ButtonBuilder()
                .setURL('https://t.me/gifs_collection_bot')
                .setLabel('Telegram бот')
                .setStyle(ButtonStyle.Link)
                .setEmoji('📱')
        );

    await reply({
        embeds: [embed],
        components: [row]
    });
}

// Помощь
async function showHelp(context: any, userTag: string) {
    const isInteraction = context.isRepliable?.();
    const reply = isInteraction ? context.editReply.bind(context) : context.reply.bind(context);

    const helpEmbed = new EmbedBuilder()
        .setColor(Colors.Blue)
        .setTitle('📚 Media Sync Bot — Справка')
        .setDescription('Полное руководство по использованию бота')
        .addFields(
            {
                name: '🔗 Slash-команды',
                value: '```\n/menu - Главное меню\n/help - Эта справка\n/stats - Статистика\n/links - Мои привязки\n/connect_telegram <код> - Привязка Telegram\n```',
                inline: false
            },
            {
                name: '🔄 Процесс синхронизации',
                value: '1. Привяжи Telegram через `/connect_telegram <код>`\n2. Отправляй медиафайлы в этот канал\n3. Бот автоматически отправит их в Telegram',
                inline: false
            },
            {
                name: '📁 Поддерживаемые форматы',
                value: '• 🎬 GIF (анимированные)\n• 🎥 Видео MP4/WebM\n• 🖼️ Фото JPEG/PNG/WebP\n• 🎵 Аудио MP3/WAV/OGG\n• 🎤 Голосовые сообщения\n• 📎 Другие документы',
                inline: true
            },
            {
                name: '⚙️ Ограничения',
                value: '• Макс. размер: 50MB\n• Видео: до 1 минуты\n• Аудио: до 5 минут',
                inline: true
            },
            {
                name: '📱 Telegram бот',
                value: '@gifs_collection_bot\nТам получаешь код для привязки',
                inline: false
            }
        )
        .setFooter({
            text: `Запрос от ${userTag}`,
            iconURL: isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL()
        })
        .setTimestamp();

    const row = new ActionRowBuilder<ButtonBuilder>()
        .addComponents(
            new ButtonBuilder()
                .setCustomId('quick_connect')
                .setLabel('Быстрая привязка')
                .setStyle(ButtonStyle.Success)
                .setEmoji('🚀'),
            new ButtonBuilder()
                .setCustomId('test_sync')
                .setLabel('Тест синхронизации')
                .setStyle(ButtonStyle.Primary)
                .setEmoji('🔄'),
            new ButtonBuilder()
                .setURL('https://t.me/gifs_collection_bot')
                .setLabel('Открыть Telegram')
                .setStyle(ButtonStyle.Link)
                .setEmoji('📱')
        );

    await reply({
        embeds: [helpEmbed],
        components: [row]
    });
}

// Статистика
async function showStats(context: any, userId: string, userTag: string) {
    try {
        const isInteraction = context.isRepliable?.();
        const reply = isInteraction ? context.editReply.bind(context) : context.reply.bind(context);

        const user = await prisma.user.findFirst({
            where: { discordId: userId },
            include: { accountLinks: true }
        });

        const totalUsers = await prisma.user.count();
        const totalLinks = await prisma.accountLink.count();
        const activeLinks = await prisma.accountLink.count({
            where: {
                AND: [
                    { telegramChatId: { not: null } },
                    { discordChannelId: { not: null } }
                ]
            }
        });

        const statsEmbed = new EmbedBuilder()
            .setColor(Colors.Green)
            .setTitle('📊 Статистика бота')
            .setThumbnail(isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL())
            .addFields(
                {
                    name: '👤 Твоя статистика',
                    value: user
                        ? `• Привязок: ${user.accountLinks.length}\n• Активных: ${user.accountLinks.filter(l => l.discordChannelId && l.telegramChatId).length}\n• Зарегистрирован: ${user.createdAt.toLocaleDateString('ru-RU')}`
                        : '❌ Ты еще не зарегистрирован',
                    inline: true
                },
                {
                    name: '🌐 Общая статистика',
                    value: `• Пользователей: ${totalUsers}\n• Привязок: ${totalLinks}\n• Активных: ${activeLinks}`,
                    inline: true
                },
                {
                    name: '⚡ Статус системы',
                    value: `• Discord бот: ✅ Онлайн\n• Telegram бот: ${telegramBot ? '✅ Онлайн' : '❌ Офлайн'}\n• База данных: ✅ Активна`,
                    inline: false
                }
            )
            .setFooter({
                text: `Статистика для ${userTag}`,
                iconURL: isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL()
            })
            .setTimestamp();

        const row = new ActionRowBuilder<ButtonBuilder>()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('refresh_stats')
                    .setLabel('Обновить')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('🔄'),
                new ButtonBuilder()
                    .setCustomId('view_my_links')
                    .setLabel('Мои привязки')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('🔗'),
                new ButtonBuilder()
                    .setCustomId('back_to_menu')
                    .setLabel('Меню')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('⬅️')
            );

        const response = await reply({
            embeds: [statsEmbed],
            components: [row]
        });

        // Обработчик кнопок для сообщений (не для взаимодействий)
        if (!isInteraction && response && response.createMessageComponentCollector) {
            const collector = response.createMessageComponentCollector({
                componentType: ComponentType.Button,
                time: 60000,
                filter: (i: any) => i.user.id === userId
            });

            collector.on('collect', async (interaction: any) => {
                if (interaction.user.id !== userId) {
                    await interaction.reply({
                        content: '❌ Эти кнопки только для тебя!',
                        ephemeral: true
                    });
                    return;
                }
                await interaction.deferUpdate();

                if (interaction.customId === 'refresh_stats') {
                    const updatedUser = await prisma.user.findFirst({
                        where: { discordId: userId },
                        include: { accountLinks: true }
                    });

                    const updatedTotalUsers = await prisma.user.count();
                    const updatedTotalLinks = await prisma.accountLink.count();

                    statsEmbed.setFields(
                        {
                            name: '👤 Твоя статистика',
                            value: updatedUser
                                ? `• Привязок: ${updatedUser.accountLinks.length}\n• Активных: ${updatedUser.accountLinks.filter(l => l.discordChannelId && l.telegramChatId).length}`
                                : '❌ Ты еще не зарегистрирован',
                            inline: true
                        },
                        {
                            name: '🌐 Общая статистика',
                            value: `• Пользователей: ${updatedTotalUsers}\n• Привязок: ${updatedTotalLinks}`,
                            inline: true
                        },
                        {
                            name: '⚡ Статус системы',
                            value: `• Discord бот: ✅ Онлайн\n• Telegram бот: ${telegramBot ? '✅ Онлайн' : '❌ Офлайн'}`,
                            inline: false
                        }
                    );

                    await interaction.editReply({ embeds: [statsEmbed] });
                } else if (interaction.customId === 'view_my_links') {
                    await showLinks(interaction, userId, userTag);
                } else if (interaction.customId === 'back_to_menu') {
                    await showMainMenu(interaction, userTag);
                }
            });

            collector.on('end', () => {
                try {
                    // Делаем кнопки неактивными после таймаута
                    const disabledRow = new ActionRowBuilder<ButtonBuilder>()
                        .addComponents(
                            new ButtonBuilder()
                                .setCustomId('refresh_stats')
                                .setLabel('Обновить')
                                .setStyle(ButtonStyle.Secondary)
                                .setEmoji('🔄')
                                .setDisabled(true),
                            new ButtonBuilder()
                                .setCustomId('view_my_links')
                                .setLabel('Мои привязки')
                                .setStyle(ButtonStyle.Secondary)
                                .setEmoji('🔗')
                                .setDisabled(true),
                            new ButtonBuilder()
                                .setCustomId('back_to_menu')
                                .setLabel('Меню')
                                .setStyle(ButtonStyle.Secondary)
                                .setEmoji('⬅️')
                                .setDisabled(true)
                        );
                    response.edit({ components: [disabledRow] }).catch(() => { });
                } catch (error) {
                    logger.warn('Error disabling buttons:', error);
                }
            });
        }

    } catch (error) {
        logger.error('Error fetching stats:', error);
        const replyMethod = context.isRepliable?.() ? context.editReply.bind(context) : context.reply.bind(context);
        await replyMethod('❌ Произошла ошибка при получении статистики');
    }
}

// Мои привязки
async function showLinks(context: any, userId: string, userTag: string) {
    try {
        const isInteraction = context.isRepliable?.();
        const reply = isInteraction ? context.editReply.bind(context) : context.reply.bind(context);

        const user = await prisma.user.findFirst({
            where: { discordId: userId },
            include: { accountLinks: true }
        });

        if (!user || user.accountLinks.length === 0) {
            const noLinksEmbed = new EmbedBuilder()
                .setColor(Colors.Yellow)
                .setTitle('🔗 Твои привязки')
                .setDescription('У тебя нет привязанных Telegram аккаунтов')
                .addFields(
                    {
                        name: 'Как привязать?',
                        value: '1. Открой Telegram бота @gifs_collection_bot\n2. Нажми "🔗 Привязать Discord"\n3. Используй код здесь: `/connect_telegram <код>`',
                        inline: false
                    },
                    {
                        name: '📱 Telegram бот',
                        value: '@gifs_collection_bot',
                        inline: true
                    },
                    {
                        name: '⏱️ Время кода',
                        value: 'Код действует 10 минут',
                        inline: true
                    }
                )
                .setFooter({
                    text: 'После привязки все медиа будут синхронизироваться автоматически',
                    iconURL: isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL()
                });

            await reply({ embeds: [noLinksEmbed] });
            return;
        }

        const linksEmbed = new EmbedBuilder()
            .setColor(Colors.Purple)
            .setTitle(`🔗 Твои привязки (${user.accountLinks.length})`)
            .setDescription('Список привязанных Telegram аккаунтов')
            .setThumbnail(isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL());

        const activeLinks = user.accountLinks.filter(l => l.telegramChatId && l.discordChannelId);
        const inactiveLinks = user.accountLinks.filter(l => !l.telegramChatId || !l.discordChannelId);

        if (activeLinks.length > 0) {
            linksEmbed.addFields({
                name: `✅ Активные (${activeLinks.length})`,
                value: activeLinks.map((link, index) =>
                    `${index + 1}. Telegram: \`${link.telegramChatId}\`\n   Канал: <#${link.discordChannelId}>\n   Направление: ${link.syncDirection}`
                ).join('\n\n'),
                inline: false
            });
        }

        if (inactiveLinks.length > 0) {
            linksEmbed.addFields({
                name: `⚠️ Неактивные (${inactiveLinks.length})`,
                value: inactiveLinks.map((link, index) =>
                    `${index + 1}. Telegram: ${link.telegramChatId || 'нет'}\n   Канал: ${link.discordChannelId || 'нет'}`
                ).join('\n\n'),
                inline: false
            });
        }

        linksEmbed.setFooter({
            text: `Всего привязок: ${user.accountLinks.length} | Активных: ${activeLinks.length}`,
            iconURL: isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL()
        });

        const row = new ActionRowBuilder<ButtonBuilder>()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('add_new_link')
                    .setLabel('Новая привязка')
                    .setStyle(ButtonStyle.Primary)
                    .setEmoji('➕'),
                new ButtonBuilder()
                    .setCustomId('refresh_links')
                    .setLabel('Обновить')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('🔄'),
                new ButtonBuilder()
                    .setCustomId('back_to_stats')
                    .setLabel('Статистика')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('📊')
            );

        await reply({
            embeds: [linksEmbed],
            components: [row]
        });

    } catch (error) {
        logger.error('Error fetching links:', error);
        const replyMethod = context.isRepliable?.() ? context.editReply.bind(context) : context.reply.bind(context);
        await replyMethod('❌ Произошла ошибка при получении списка привязок');
    }
}

// Привязка Telegram
async function handleTelegramConnection(context: any, userId: string, channelId: string, userTag: string, code: string) {
    const isInteraction = context.isRepliable?.();
    const reply = isInteraction ? context.editReply.bind(context) : context.reply.bind(context);

    // Проверяем длину кода
    if (code.length !== 6 || !/^\d+$/.test(code)) {
        const formatEmbed = new EmbedBuilder()
            .setColor(Colors.Red)
            .setTitle('❌ Неверный формат кода')
            .setDescription('Код должен содержать **ровно 6 цифр**\n\nПример: `/connect_telegram 123456`')
            .setFooter({ text: 'Проверь правильность ввода' });

        await reply({ embeds: [formatEmbed] });
        logger.warn(`Invalid code format from Discord user ${userId}: ${code}`);
        return;
    }

    const processingEmbed = new EmbedBuilder()
        .setColor(Colors.Yellow)
        .setTitle('⏳ Проверяю код...')
        .setDescription('Пожалуйста, подожди')
        .setFooter({ text: 'Проверка может занять несколько секунд' })
        .setTimestamp();

    const response = await reply({ embeds: [processingEmbed] });
    const editReply = isInteraction ?
        context.editReply.bind(context) :
        (response && response.edit) ? response.edit.bind(response) : reply;

    try {
        const temp = await prisma.tempAuth.findUnique({
            where: { code },
        });

        if (!temp) {
            const invalidEmbed = new EmbedBuilder()
                .setColor(Colors.Red)
                .setTitle('❌ Код не найден')
                .setDescription('Проверь правильность кода или запроси новый в Telegram\n\nКод действует **10 минут**')
                .setFooter({ text: 'Используй /help для помощи' });

            await editReply({ embeds: [invalidEmbed] });
            logger.warn(`Discord user ${userId} tried invalid connect code: ${code}`);
            return;
        }

        // Проверяем, не истек ли код (10 минут)
        const codeAge = Date.now() - temp.createdAt.getTime();
        const maxAge = 10 * 60 * 1000; // 10 минут

        if (codeAge > maxAge) {
            await prisma.tempAuth.delete({ where: { code } });

            const expiredEmbed = new EmbedBuilder()
                .setColor(Colors.Red)
                .setTitle('❌ Код устарел')
                .setDescription('Код действителен только 10 минут\n\nЗапроси новый код в Telegram боте')
                .setFooter({ text: '@gifs_collection_bot' });

            await editReply({ embeds: [expiredEmbed] });
            logger.warn(`Discord user ${userId} tried expired code: ${code}`);
            return;
        }

        // Проверяем, не привязан ли уже этот Telegram
        const existingLink = await prisma.accountLink.findFirst({
            where: {
                telegramChatId: temp.telegramId,
                userId: { not: userId }
            },
            include: { user: true }
        });

        if (existingLink) {
            const alreadyLinkedEmbed = new EmbedBuilder()
                .setColor(Colors.Orange)
                .setTitle('⚠️ Telegram уже привязан')
                .setDescription(`Этот Telegram аккаунт уже привязан к другому Discord пользователю`)
                .addFields({
                    name: 'Что делать?',
                    value: '1. Используй другой Telegram аккаунт\n2. Или отвяжи старую привязку в Telegram'
                })
                .setFooter({ text: 'Один Telegram — один Discord' });

            await editReply({ embeds: [alreadyLinkedEmbed] });
            return;
        }

        // Создаем или находим пользователя
        const user = await UsersService.byDiscord(userId, isInteraction ? context.user.username : context.author.username);

        logger.info(`Creating link: Discord ${userId} -> Telegram ${temp.telegramId}`);

        // Создаем связь
        await prisma.accountLink.create({
            data: {
                syncDirection: "both",
                userId: user.id,
                telegramChatId: temp.telegramId!,
                discordChannelId: channelId,
            },
        });

        // Удаляем временный код
        await prisma.tempAuth.delete({ where: { code } });

        // Уведомляем в Telegram
        try {
            await telegramBot.api.sendMessage(
                temp.telegramId!,
                `✅ *Discord аккаунт привязан!*\n\n` +
                `👤 Пользователь: ${userTag}\n` +
                `📱 Discord ID: ${userId}\n` +
                `💬 Канал: ${channelId}\n\n` +
                `🔄 Теперь все медиа будут синхронизироваться автоматически!`,
                { parse_mode: "Markdown" }
            );
        } catch (telegramError) {
            logger.warn(`Could not send confirmation to Telegram`, telegramError);
        }

        const row = new ActionRowBuilder<ButtonBuilder>()
            .addComponents(
                new ButtonBuilder()
                    .setCustomId('send_test_media')
                    .setLabel('Отправить тестовое сообщение')
                    .setStyle(ButtonStyle.Primary)
                    .setEmoji('🎬'),
                new ButtonBuilder()
                    .setCustomId('view_my_links_now')
                    .setLabel('Посмотреть привязки')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('🔗'),
                new ButtonBuilder()
                    .setCustomId('get_tutorial')
                    .setLabel('Руководство')
                    .setStyle(ButtonStyle.Secondary)
                    .setEmoji('📚')
            );

        const successEmbed = new EmbedBuilder()
            .setColor(Colors.Green)
            .setTitle('✅ Привязка успешна!')
            .setDescription(`Telegram аккаунт привязан к ${userTag}`)
            .setThumbnail(isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL())
            .addFields(
                {
                    name: '📱 Telegram ID',
                    value: `\`${temp.telegramId}\``,
                    inline: true
                },
                {
                    name: '💬 Discord канал',
                    value: `<#${channelId}>`,
                    inline: true
                },
                {
                    name: '🔄 Синхронизация',
                    value: '**Активирована**\nМедиа будут отправляться в обе стороны',
                    inline: false
                }
            )
            .setFooter({
                text: 'Отправь любой медиафайл чтобы проверить синхронизацию!',
                iconURL: isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL()
            })
            .setTimestamp();

        await editReply({
            embeds: [successEmbed],
            components: [row]
        });

        logger.info(`Successfully linked Discord ${userId} with Telegram ${temp.telegramId}`);

        // Обработчик кнопок для сообщений
        if (!isInteraction && response && response.createMessageComponentCollector) {
            const collector = response.createMessageComponentCollector({
                componentType: ComponentType.Button,
                time: 60000,
                filter: (i: any) => i.user.id === userId
            });

            collector.on('collect', async (interaction: any) => {
                if (interaction.user.id !== userId) {
                    await interaction.reply({
                        content: '❌ Эти кнопки только для тебя!',
                        ephemeral: true
                    });
                    return;
                }

                if (interaction.customId === 'send_test_media') {
                    await interaction.deferReply({ ephemeral: true });

                    try {
                        await telegramBot.api.sendMessage(
                            temp.telegramId!,
                            `🎉 *Тестовое сообщение из Discord!*\n\n` +
                            `Привет! Синхронизация работает отлично.\n` +
                            `Discord пользователь: ${userTag}\n\n` +
                            `Теперь попробуй отправить медиафайл в Discord канал 👇`,
                            { parse_mode: "Markdown" }
                        );

                        await interaction.editReply({
                            content: '✅ Тестовое сообщение отправлено в Telegram!'
                        });
                    } catch (error) {
                        await interaction.editReply({
                            content: '❌ Не удалось отправить тестовое сообщение'
                        });
                    }
                } else if (interaction.customId === 'view_my_links_now') {
                    await interaction.deferReply({ ephemeral: true });
                    await showLinks(interaction, userId, userTag);
                    await interaction.deleteReply();
                } else if (interaction.customId === 'get_tutorial') {
                    await interaction.deferReply({ ephemeral: true });
                    await showHelp(interaction, userTag);
                    await interaction.deleteReply();
                }
            });

            collector.on('end', () => {
                try {
                    // Делаем кнопки неактивными после таймаута
                    const disabledRow = new ActionRowBuilder<ButtonBuilder>()
                        .addComponents(
                            new ButtonBuilder()
                                .setCustomId('send_test_media')
                                .setLabel('Отправить тестовое сообщение')
                                .setStyle(ButtonStyle.Primary)
                                .setEmoji('🎬')
                                .setDisabled(true),
                            new ButtonBuilder()
                                .setCustomId('view_my_links_now')
                                .setLabel('Посмотреть привязки')
                                .setStyle(ButtonStyle.Secondary)
                                .setEmoji('🔗')
                                .setDisabled(true),
                            new ButtonBuilder()
                                .setCustomId('get_tutorial')
                                .setLabel('Руководство')
                                .setStyle(ButtonStyle.Secondary)
                                .setEmoji('📚')
                                .setDisabled(true)
                        );
                    response.edit({ components: [disabledRow] }).catch(() => { });
                } catch (error) {
                    logger.warn('Error disabling buttons:', error);
                }
            });
        }

    } catch (error) {
        logger.error(`Failed to process connect_telegram for user ${userId}`, error);

        const errorEmbed = new EmbedBuilder()
            .setColor(Colors.Red)
            .setTitle('❌ Ошибка привязки')
            .setDescription('Произошла ошибка. Попробуй еще раз или обратись к администратору')
            .addFields({
                name: 'Что делать?',
                value: '1. Проверь правильность кода\n2. Попробуй получить новый код\n3. Напиши /help для помощи'
            })
            .setFooter({ text: 'Код действителен 10 минут' });

        await editReply({ embeds: [errorEmbed] });
    }
}

// Обработка тестового медиа из кнопки
async function handleTestMediaFromButton(interaction: any, userId: string, userTag: string) {
    try {
        await interaction.editReply({
            content: '⏳ Отправляю тестовое сообщение в Telegram...'
        });

        // Находим пользователя и его привязки
        const user = await prisma.user.findFirst({
            where: { discordId: userId },
            include: {
                accountLinks: {
                    where: { telegramChatId: { not: null } }
                }
            }
        });

        if (!user || user.accountLinks.length === 0) {
            await interaction.editReply({
                content: '❌ Нет активных привязок Telegram'
            });
            return;
        }

        let sentCount = 0;
        for (const link of user.accountLinks) {
            if (link.telegramChatId) {
                try {
                    await telegramBot.api.sendMessage(
                        link.telegramChatId,
                        `🎉 *Тестовое сообщение из Discord!*\n\n` +
                        `Привет! Синхронизация работает отлично.\n` +
                        `Discord пользователь: ${userTag}\n\n` +
                        `Теперь попробуй отправить медиафайл в Discord канал 👇`,
                        { parse_mode: "Markdown" }
                    );
                    sentCount++;
                } catch (error) {
                    logger.error(`Failed to send test to Telegram ${link.telegramChatId}`, error);
                }
            }
        }

        if (sentCount > 0) {
            await interaction.editReply({
                content: `✅ Тестовое сообщение отправлено в ${sentCount} чат(ов)!`
            });
        } else {
            await interaction.editReply({
                content: '❌ Не удалось отправить тестовое сообщение'
            });
        }

    } catch (error) {
        logger.error('Error in handleTestMediaFromButton:', error);
        await interaction.editReply({
            content: '❌ Произошла ошибка при отправке тестового сообщения'
        });
    }
}

// Тест синхронизации
async function handleTestSync(context: any, userId: string, userTag: string) {
    const isInteraction = context.isRepliable?.();
    const reply = isInteraction ? context.editReply.bind(context) : context.reply.bind(context);

    try {
        // Проверяем наличие привязок
        const user = await prisma.user.findFirst({
            where: { discordId: userId },
            include: {
                accountLinks: {
                    where: { telegramChatId: { not: null } }
                }
            }
        });

        if (!user || user.accountLinks.length === 0) {
            const noLinksEmbed = new EmbedBuilder()
                .setColor(Colors.Yellow)
                .setTitle('⚠️ Нет привязанных аккаунтов')
                .setDescription('Сначала привяжи Telegram аккаунт через `/connect_telegram <код>`')
                .setFooter({
                    text: 'Получи код в @gifs_collection_bot',
                    iconURL: isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL()
                });

            await reply({ embeds: [noLinksEmbed] });
            return;
        }

        const testEmbed = new EmbedBuilder()
            .setColor(Colors.Blue)
            .setTitle('🔄 Тест синхронизации')
            .setDescription(`Отправляю тестовое сообщение в ${user.accountLinks.length} привязанный(ых) чат(ов)`)
            .setFooter({
                text: `Тест от ${userTag}`,
                iconURL: isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL()
            })
            .setTimestamp();

        await reply({ embeds: [testEmbed] });

        // Отправляем тестовые сообщения
        let successCount = 0;
        let failCount = 0;

        for (const link of user.accountLinks) {
            try {
                await telegramBot.api.sendMessage(
                    link.telegramChatId!,
                    `✅ *Тест синхронизации успешен!*\n\n` +
                    `Discord пользователь: ${userTag}\n` +
                    `Время: ${new Date().toLocaleString('ru-RU')}\n\n` +
                    `🔄 Теперь попробуй отправить медиафайл в Discord канал!`,
                    { parse_mode: "Markdown" }
                );
                successCount++;
                logger.info(`Test message sent to Telegram ${link.telegramChatId}`);
            } catch (error) {
                failCount++;
                logger.error(`Failed to send test to Telegram ${link.telegramChatId}`, error);
            }
        }

        const resultEmbed = new EmbedBuilder()
            .setColor(successCount > 0 ? Colors.Green : Colors.Red)
            .setTitle(successCount > 0 ? '✅ Тест пройден!' : '❌ Тест не пройден')
            .setDescription(`Результаты тестирования синхронизации:`)
            .addFields(
                {
                    name: '📤 Отправлено успешно',
                    value: `${successCount} из ${user.accountLinks.length}`,
                    inline: true
                },
                {
                    name: '❌ Ошибки',
                    value: `${failCount} из ${user.accountLinks.length}`,
                    inline: true
                },
                {
                    name: '📊 Статус',
                    value: successCount === user.accountLinks.length ?
                        '✅ Все подключения работают' :
                        successCount > 0 ?
                            '⚠️ Частичные проблемы' :
                            '❌ Все подключения не работают',
                    inline: false
                }
            )
            .setFooter({
                text: 'Теперь попробуй отправить медиафайл в Discord',
                iconURL: isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL()
            })
            .setTimestamp();

        if (!isInteraction) {
            await context.followUp({ embeds: [resultEmbed] });
        } else {
            await reply({ embeds: [resultEmbed] });
        }

    } catch (error) {
        logger.error('Error in test sync:', error);
        const errorEmbed = new EmbedBuilder()
            .setColor(Colors.Red)
            .setTitle('❌ Ошибка тестирования')
            .setDescription('Произошла ошибка при тестировании синхронизации')
            .setFooter({
                text: 'Попробуй позже или проверь логи',
                iconURL: isInteraction ? context.user.displayAvatarURL() : context.author.displayAvatarURL()
            });

        await reply({ embeds: [errorEmbed] });
    }
}

// Обработка медиа файлов
async function handleMediaAttachments(message: any, userId: string, userTag: string) {
    // Проверяем существующие привязки
    const userInDb = await prisma.user.findFirst({
        where: { discordId: userId },
        include: {
            accountLinks: {
                where: {
                    telegramChatId: { not: null }
                }
            }
        }
    });

    if (!userInDb) {
        if (message.attachments.size > 0) {
            const noAccountEmbed = new EmbedBuilder()
                .setColor(Colors.Yellow)
                .setTitle('🔗 Привяжи Telegram аккаунт')
                .setDescription('Для синхронизации медиа нужно привязать Telegram')
                .addFields(
                    {
                        name: '📱 Шаг 1',
                        value: 'Открой Telegram бота @gifs_collection_bot',
                        inline: true
                    },
                    {
                        name: '🔑 Шаг 2',
                        value: 'Нажми "Привязать Discord"',
                        inline: true
                    },
                    {
                        name: '💬 Шаг 3',
                        value: 'Используй код здесь: `/connect_telegram <код>`',
                        inline: false
                    }
                )
                .setFooter({
                    text: 'После привязки все медиа будут синхронизироваться автоматически',
                    iconURL: message.author.displayAvatarURL()
                });

            await message.reply({ embeds: [noAccountEmbed] });
        }
        return;
    }

    if (userInDb.accountLinks.length === 0 && message.attachments.size > 0) {
        const noLinksEmbed = new EmbedBuilder()
            .setColor(Colors.Orange)
            .setTitle('⚠️ Нет привязанных Telegram аккаунтов')
            .setDescription('У тебя есть аккаунт, но нет активных привязок')
            .addFields({
                name: 'Как привязать?',
                value: 'Используй команду `/connect_telegram <код>`\nКод получаешь в Telegram'
            })
            .setFooter({
                text: 'Код действует 10 минут',
                iconURL: message.author.displayAvatarURL()
            });

        await message.reply({ embeds: [noLinksEmbed] });
        return;
    }

    // Обработка каждого вложения
    let totalProcessed = 0;
    let totalFailed = 0;
    const failedReasons: string[] = [];

    for (const attachment of message.attachments.values()) {
        try {
            const processingEmbed = new EmbedBuilder()
                .setColor(Colors.Blue)
                .setTitle('⏳ Обработка медиа...')
                .setDescription(`Файл: ${attachment.name || 'Без имени'}`)
                .addFields({
                    name: '📊 Статус',
                    value: '• Скачивание файла\n• Проверка формата\n• Подготовка к отправке'
                })
                .setFooter({
                    text: 'Пожалуйста, подожди',
                    iconURL: message.author.displayAvatarURL()
                })
                .setTimestamp();

            const statusMessage = await message.reply({ embeds: [processingEmbed] });

            // Скачиваем файл
            const response = await fetch(attachment.url);
            if (!response.ok) {
                throw new Error(`Ошибка загрузки: ${response.statusText}`);
            }

            const arrayBuffer = await response.arrayBuffer();
            const buffer = Buffer.from(arrayBuffer);

            // Определяем тип медиа
            const mediaType = determineMediaType(attachment);

            // Проверяем, является ли файл GIF
            let isGif = false;
            let hasAudio = false;

            // Для видео и анимаций делаем анализ
            if (mediaType === 'animation' || mediaType === 'video') {
                try {
                    const quickInfo = await VideoAnalyzer.getQuickInfo(buffer, attachment.name);
                    isGif = quickInfo.isGif;
                    hasAudio = quickInfo.hasAudio;

                    logger.debug(`Video analysis: isGif=${isGif}, hasAudio=${hasAudio}`);
                } catch (analysisError) {
                    logger.warn('Video analysis failed, using fallback:', analysisError);
                    // При ошибке анализа используем fallback логику
                    if (attachment.name?.toLowerCase().includes('.gif') ||
                        attachment.contentType?.includes('gif')) {
                        isGif = true;
                        hasAudio = false;
                    }
                }
            } else if (mediaType === 'document' || mediaType === 'photo') {
                // Для документов и фото проверяем по имени файла и MIME типу
                if (attachment.name?.toLowerCase().includes('.gif') ||
                    attachment.contentType?.includes('gif')) {
                    isGif = true;
                }
            }

            // Создаем информацию о медиа
            const mediaInfo: MediaInfo = {
                type: mediaType,
                mimeType: attachment.contentType || 'application/octet-stream',
                fileName: attachment.name || 'file',
                fileSize: attachment.size || buffer.length,
                hasAudio: hasAudio,
                isGif: isGif
            };

            // Обновляем статус
            const processingEmbed2 = new EmbedBuilder()
                .setColor(Colors.Gold)
                .setTitle('⚙️ Обработка файла...')
                .setDescription(`Файл: ${attachment.name || mediaInfo.fileName}`)
                .addFields(
                    {
                        name: '📁 Тип',
                        value: getMediaTypeEmoji(mediaType),
                        inline: true
                    },
                    {
                        name: '📏 Размер',
                        value: `${(buffer.length / 1024 / 1024).toFixed(2)} MB`,
                        inline: true
                    },
                    {
                        name: '👤 Отправитель',
                        value: userTag,
                        inline: true
                    },
                    {
                        name: '🔍 Анализ',
                        value: isGif ? '🎬 GIF' : (hasAudio ? '🎵 Со звуком' : '🔇 Без звука'),
                        inline: true
                    }
                )
                .setFooter({
                    text: 'Подготовка к отправке...',
                    iconURL: message.author.displayAvatarURL()
                });

            await statusMessage.edit({ embeds: [processingEmbed2] });

            // Обрабатываем медиа через MediaProcessor
            const processedMedia = await MediaProcessor.processTelegramMedia(buffer, mediaInfo, {
                convertToGif: true,
                maxFileSizeMB: 50,
                keepOriginal: false,
                detectAudio: true,
                detectGif: true
            });

            // Обновляем статус
            const sendingEmbed = new EmbedBuilder()
                .setColor(Colors.Purple)
                .setTitle('📤 Отправка в Telegram...')
                .setDescription(`Файл: ${attachment.name || mediaInfo.fileName}`)
                .addFields(
                    {
                        name: '🎯 Назначено',
                        value: `${userInDb.accountLinks.length} чат(ов)`,
                        inline: true
                    },
                    {
                        name: '📁 Формат',
                        value: getMediaTypeEmoji(mediaType),
                        inline: true
                    },
                    {
                        name: '👤 Отправитель',
                        value: userTag,
                        inline: true
                    },
                    {
                        name: '🔧 Конвертация',
                        value: processedMedia.wasConverted ? '✅ Да' : '❌ Нет',
                        inline: true
                    }
                )
                .setFooter({
                    text: 'Отправка может занять некоторое время',
                    iconURL: message.author.displayAvatarURL()
                });

            await statusMessage.edit({ embeds: [sendingEmbed] });

            // Отправляем в Telegram через все привязанные чаты
            let sentCount = 0;
            const failedTelegramIds: string[] = [];

            for (const link of userInDb.accountLinks) {
                if (link.telegramChatId) {
                    try {
                        const file = new InputFile(processedMedia.buffer, processedMedia.fileName);
                        let caption = `🔄 Медиа из Discord\n`;
                        caption += `👤 От: ${userTag}\n`;
                        caption += `💬 Канал: ${message.channel.name || 'неизвестно'}\n`;
                        caption += `📁 Файл: ${attachment.name || mediaInfo.fileName}`;

                        if (processedMedia.wasConverted) {
                            caption += `\n🔧 Автоматически конвертировано`;
                        }

                        // Отправляем в зависимости от результата обработки
                        if (processedMedia.isGif) {
                            // Отправляем как анимацию (GIF)
                            await telegramBot.api.sendAnimation(link.telegramChatId, file, {
                                caption: caption,
                                parse_mode: "HTML"
                            });
                        } else if (mediaType === 'photo') {
                            // Отправляем как фото
                            await telegramBot.api.sendPhoto(link.telegramChatId, file, {
                                caption: caption,
                                parse_mode: "HTML"
                            });
                        } else if (mediaType === 'video' && !processedMedia.isGif) {
                            // Отправляем как видео (если не конвертировали в GIF)
                            await telegramBot.api.sendVideo(link.telegramChatId, file, {
                                caption: caption,
                                parse_mode: "HTML"
                            });
                        } else if (mediaType === 'audio' || mediaType === 'voice') {
                            // Отправляем как аудио
                            await telegramBot.api.sendAudio(link.telegramChatId, file, {
                                caption: caption,
                                parse_mode: "HTML"
                            });
                        } else {
                            // Отправляем как документ
                            await telegramBot.api.sendDocument(link.telegramChatId, file, {
                                caption: caption,
                                parse_mode: "HTML"
                            });
                        }

                        sentCount++;
                        logger.info(`Media sent to Telegram ${link.telegramChatId} from Discord user ${userId}`);
                    } catch (telegramError) {
                        failedTelegramIds.push(link.telegramChatId);
                        logger.error(`Failed to send to Telegram ${link.telegramChatId}`, telegramError);
                    }
                }
            }

            // Обновляем финальный статус
            let resultEmbed: EmbedBuilder;

            if (sentCount > 0) {
                totalProcessed++;

                resultEmbed = new EmbedBuilder()
                    .setColor(Colors.Green)
                    .setTitle('✅ Успешно отправлено!')
                    .setDescription(`Файл отправлен в ${sentCount} Telegram чат(ов)`)
                    .addFields(
                        {
                            name: '📁 Файл',
                            value: processedMedia.fileName || 'Неизвестно',
                            inline: true
                        },
                        {
                            name: '👤 Отправитель',
                            value: userTag,
                            inline: true
                        },
                        {
                            name: '🎯 Доставлено',
                            value: `${sentCount}/${userInDb.accountLinks.length}`,
                            inline: true
                        },
                        {
                            name: '📁 Тип',
                            value: processedMedia.isGif ? '🎬 GIF' : getMediaTypeEmoji(mediaType),
                            inline: true
                        }
                    );

                if (processedMedia.wasConverted) {
                    resultEmbed.addFields({
                        name: '🔧 Конвертация',
                        value: 'Файл был автоматически оптимизирован',
                        inline: false
                    });
                }

                if (failedTelegramIds.length > 0) {
                    resultEmbed.addFields({
                        name: '⚠️ Частичные ошибки',
                        value: `Не удалось отправить в ${failedTelegramIds.length} чат(ов)`,
                        inline: false
                    });
                }

                resultEmbed.setFooter({
                    text: 'Файл успешно синхронизирован',
                    iconURL: message.author.displayAvatarURL()
                });
            } else {
                totalFailed++;
                failedReasons.push(`${attachment.name || mediaInfo.fileName}: Не удалось отправить ни в один чат`);

                resultEmbed = new EmbedBuilder()
                    .setColor(Colors.Red)
                    .setTitle('❌ Ошибка отправки')
                    .setDescription('Не удалось отправить файл в Telegram')
                    .addFields({
                        name: '🔧 Возможные причины',
                        value: '• Бот не добавлен в чат\n• Ошибка сети\n• Ограничения Telegram\n• Неверный формат файла'
                    })
                    .setFooter({
                        text: 'Попробуй отправить файл еще раз',
                        iconURL: message.author.displayAvatarURL()
                    });
            }

            await statusMessage.edit({ embeds: [resultEmbed] });

        } catch (error) {
            totalFailed++;
            failedReasons.push(`${attachment.name || 'Неизвестный файл'}: ${(error as Error).message}`);
            logger.error(`Failed to process attachment from user ${userId}`, error);
        }
    }

    // Итоговый отчет если обрабатывалось несколько файлов
    if (message.attachments.size > 1) {
        const summaryEmbed = new EmbedBuilder()
            .setColor(totalProcessed > 0 ? Colors.Green : Colors.Red)
            .setTitle(`📊 Итог обработки (${message.attachments.size} файлов)`)
            .setDescription(`✅ Успешно: ${totalProcessed}\n❌ Ошибок: ${totalFailed}`)
            .setTimestamp();

        if (failedReasons.length > 0) {
            summaryEmbed.addFields({
                name: 'Причины ошибок',
                value: failedReasons.slice(0, 3).join('\n') + (failedReasons.length > 3 ? '\n...' : ''),
                inline: false
            });
        }

        await message.reply({ embeds: [summaryEmbed] });
    }
}

// Вспомогательная функция для получения emoji типа медиа
function getMediaTypeEmoji(type: string): string {
    const emojis: Record<string, string> = {
        'animation': '🎬 GIF',
        'video': '🎥 Видео',
        'photo': '🖼️ Фото',
        'audio': '🎵 Аудио',
        'voice': '🎤 Голосовое',
        'document': '📎 Документ'
    };

    return emojis[type] || type;
}

// Приветственное сообщение (опционально)
async function showWelcomeMessage(message: any, userTag: string) {
    const welcomeEmbed = new EmbedBuilder()
        .setColor(Colors.Blurple)
        .setTitle('🎬 Media Sync Bot — Добро пожаловать!')
        .setDescription('Я синхронизирую медиа между Discord и Telegram')
        .addFields(
            {
                name: '🚀 Как начать?',
                value: '1. Привяжи Telegram через `/connect_telegram <код>`\n2. Отправляй медиафайлы в этот канал\n3. Наслаждайся синхронизацией!',
                inline: false
            },
            {
                name: '📱 Telegram бот',
                value: '@gifs_collection_bot',
                inline: true
            },
            {
                name: '🆘 Помощь',
                value: '`/help` - Все команды',
                inline: true
            }
        )
        .setFooter({
            text: `Приветствуем, ${userTag}! Просто отправь мне любой медиафайл!`,
            iconURL: message.author.displayAvatarURL()
        })
        .setTimestamp();

    await message.reply({ embeds: [welcomeEmbed] });
}

// ==================== ОБРАБОТКА ОШИБОК ====================
discordClient.on(Events.Error, (error) => {
    logger.error("Discord bot error:", error);
});

discordClient.on(Events.Warn, (warning) => {
    logger.warn("Discord bot warning:", warning);
});

discordClient.on(Events.Debug, (debug) => {
    logger.debug("Discord bot debug:", debug);
});

// ==================== ЗАПУСК БОТА ====================
export const startDiscordBot = async () => {
    try {
        await discordClient.login(env.discordBotToken);
        logger.info("✅ Discord bot started successfully!");

        return discordClient;
    } catch (error) {
        logger.error("❌ Failed to start Discord bot", error);
        throw error;
    }
};

// ==================== ОСТАНОВКА БОТА ====================
export const stopDiscordBot = async () => {
    logger.info('Stopping Discord bot...');

    try {
        if (discordClient && discordClient.isReady()) {
            // Отключаем все слушатели
            discordClient.removeAllListeners();

            // Завершаем подключение
            discordClient.destroy();
            logger.info('Discord bot stopped successfully');
        } else {
            logger.info('Discord bot was not running');
        }
    } catch (error) {
        logger.error('Error stopping Discord bot:', error);
        throw error;
    }
};

export default discordClient;
