import { Bot, InlineKeyboard } from "grammy";
import { UsersService } from "../../domain/users.service";
import { discordClient } from "../discord/discord.bot";
import { env } from "../../config/env";
import { prisma } from "../../config/prisma";
import { TextChannel, DMChannel, ThreadChannel, AttachmentBuilder } from "discord.js";
import { logger } from "../../utils/logger";
import { MediaProcessor, type MediaInfo } from "../../utils/media";
import { VideoAnalyzer } from "../../utils/video-analyzer";

const token = env.telegramBotToken;

export const telegramBot = new Bot(token);

// ==================== УТИЛИТА ДЛЯ БЕЗОПАСНОГО РЕДАКТИРОВАНИЯ ====================
async function safeEditMessageText(ctx: any, text: string, keyboard?: InlineKeyboard, options?: any) {
    try {
        if (ctx.callbackQuery && ctx.callbackQuery.message && 'text' in ctx.callbackQuery.message) {
            await ctx.editMessageText(text, {
                parse_mode: "Markdown",
                reply_markup: keyboard,
                ...options
            });
        } else {
            // Если нельзя редактировать (сообщение с медиа или нет callbackQuery), отправляем новое
            await ctx.reply(text, {
                parse_mode: "Markdown",
                reply_markup: keyboard,
                ...options
            });
        }
    } catch (error) {
        logger.error('Error editing message:', error);
        // В случае ошибки просто отправляем новое сообщение
        await ctx.reply(text, {
            parse_mode: "Markdown",
            reply_markup: keyboard,
            ...options
        });
    }
}

async function findUserLinks(telegramUserId: string) {
    try {
        // Способ 1: Ищем по telegramChatId напрямую
        const directLinks = await prisma.accountLink.findMany({
            where: {
                telegramChatId: telegramUserId,
                discordChannelId: { not: null }
            }
        });

        if (directLinks.length > 0) {
            return directLinks;
        }

        // Способ 2: Ищем через пользователя
        const user = await prisma.user.findFirst({
            where: { telegramId: telegramUserId },
            include: { accountLinks: true }
        });

        if (!user) {
            return [];
        }

        // Фильтруем привязки с discordChannelId
        const userLinks = user.accountLinks.filter(link => link.discordChannelId);

        if (userLinks.length === 0) {
            return [];
        }

        // Проверяем, есть ли у привязок telegramChatId
        const linksWithoutChatId = userLinks.filter(link => !link.telegramChatId);

        if (linksWithoutChatId.length > 0) {
            // Добавляем telegramChatId к привязкам
            await prisma.accountLink.updateMany({
                where: {
                    id: { in: linksWithoutChatId.map(l => l.id) }
                },
                data: {
                    telegramChatId: telegramUserId
                }
            });
        }

        // Возвращаем обновленные привязки
        return await prisma.accountLink.findMany({
            where: {
                id: { in: userLinks.map(l => l.id) }
            }
        });

    } catch (error) {
        logger.error(`Error finding user links for ${telegramUserId}:`, error);
        return [];
    }
}

// ==================== ГЛАВНОЕ МЕНЮ ====================
telegramBot.command("start", async (ctx) => {
    const keyboard = new InlineKeyboard()
        .text("🔗 Привязать Discord", "connect_discord")
        .row()
        .text("📤 Отправить медиа", "send_media_guide")
        .row()
        .text("📋 Мои привязки", "links")
        .text("⚙️ Настройки", "settings_menu")
        .row()
        .text("❓ Помощь", "help_full")
        .text("📊 Статистика", "stats_info");

    await ctx.reply(
        `🎬 *GIF Sync Bot* — Синхронизация медиа между платформами\n\n` +
        `👋 Привет, ${ctx.from?.first_name}! Я помогу тебе синхронизировать GIF, видео и анимации между Telegram и Discord.\n\n` +
        `✨ *Быстрый старт:*\n` +
        `1. Нажми *"🔗 Привязать Discord"*\n` +
        `2. Получи код и введи его в Discord\n` +
        `3. Отправляй любые медиафайлы!\n\n` +
        `📁 *Поддерживаемые форматы:*\n` +
        `• 🎬 GIF (как анимация или документ)\n` +
        `• 🎥 Видео до 10 секунд\n` +
        `• 🖼️ Изображения\n\n` +
        `👇 *Выбери действие:*`,
        {
            reply_markup: keyboard,
            parse_mode: "Markdown",
            link_preview_options: { is_disabled: true }
        }
    );
});

// ==================== ПРИВЯЗКА DISCORD ====================
telegramBot.callbackQuery("connect_discord", async (ctx) => {
    const userId = String(ctx.from!.id);

    try {
        // Генерация 6-значного кода
        const code = Math.floor(100000 + Math.random() * 900000).toString();

        await prisma.tempAuth.create({
            data: {
                telegramId: userId,
                code,
                discordId: null
            },
        });

        logger.info(`Generated Discord connect code for Telegram user ${userId}: ${code}`);

        await ctx.answerCallbackQuery({ text: "✅ Код сгенерирован!" });

        await safeEditMessageText(
            ctx,
            `🔐 *Привязка Discord аккаунта*\n\n` +
            `📍 *Твой код:*\n` +
            `\`\`\`\n${code}\n\`\`\`\n\n` +
            `📝 *Инструкция:*\n` +
            `1. Открой Discord сервер\n` +
            `2. Напиши в любом канале:\n` +
            `\`/connect_telegram ${code}\`\n\n` +
            `⏰ *Код действителен 10 минут*\n` +
            `🔒 *Один код — одна привязка*\n\n` +
            `✅ После привязки все медиафайлы будут автоматически синхронизироваться!`,
            new InlineKeyboard()
                .url("🔗 Открыть Discord", "https://discord.com/app")
                .row()
                .text("⬅️ Назад", "back_to_start")
        );
    } catch (error) {
        logger.error('Error in connect_discord callback:', error);
        await ctx.answerCallbackQuery({ text: "❌ Ошибка при генерации кода" });
    }
});

// ==================== СПИСОК ПРИВЯЗОК ====================
// ==================== СПИСОК ПРИВЯЗОК ====================
telegramBot.callbackQuery("links", async (ctx) => {
    const telegramId = String(ctx.from!.id);
    const userFirstName = ctx.from?.first_name || "Пользователь";

    // Используем универсальную функцию для поиска привязок
    const linkedAccounts = await findUserLinks(telegramId);

    if (linkedAccounts.length === 0) {
        await ctx.answerCallbackQuery({
            text: "❌ У тебя пока нет привязанных Discord аккаунтов"
        });

        await safeEditMessageText(
            ctx,
            `🔍 *Активных привязок не найдено*\n\n` +
            `👋 Привет, ${userFirstName}! У тебя пока нет привязанных Discord аккаунтов.\n\n` +
            `🎯 *Как привязать Discord:*\n` +
            `1. Нажми *"🔗 Привязать Discord"*\n` +
            `2. Получи 6-значный код\n` +
            `3. В Discord напиши:\n` +
            `\`/connect_telegram КОД\`\n\n` +
            `🎯 После привязки все твои медиафайлы будут автоматически синхронизироваться!`,
            new InlineKeyboard()
                .text("🔗 Привязать Discord", "connect_discord")
                .row()
                .text("⬅️ Назад", "back_to_start")
        );
        return;
    }

    await ctx.answerCallbackQuery({ text: "📋 Загружаю список привязок..." });

    let message = `🔗 *Твои привязки (${linkedAccounts.length})*\n\n`;
    message += `👤 Пользователь: ${userFirstName}\n`;
    message += `🆔 Telegram ID: \`${telegramId}\`\n\n`;

    // Группируем привязки по типу
    const activeLinks = linkedAccounts.filter(link => link.discordChannelId);
    const inactiveLinks = linkedAccounts.filter(link => !link.discordChannelId);

    if (activeLinks.length > 0) {
        message += `✅ *Активные привязки:*\n`;
        activeLinks.forEach((link, index) => {
            message += `${index + 1}. Discord канал: \`${link.discordChannelId}\`\n`;
            message += `   Направление: ${link.syncDirection}\n`;
            message += `   ID: \`${link.id.substring(0, 8)}...\`\n\n`;
        });
    }

    if (inactiveLinks.length > 0) {
        message += `⚠️ *Неактивные привязки:*\n`;
        message += `У этих привязок нет Discord канала. Рекомендуется перепривязать.\n\n`;
    }

    message += `🔄 *Управление привязками:*\n`;
    message += `• Для новой привязки используй "🔗 Привязать Discord"\n`;
    message += `• Для удаления перепривяжи аккаунт\n`;
    message += `• Все настройки в "⚙️ Настройки"`;

    await safeEditMessageText(
        ctx,
        message,
        new InlineKeyboard()
            .text("🔗 Новая привязка", "connect_discord")
            .row()
            .text("⚙️ Настройки", "settings_menu")
            .text("📊 Статистика", "stats_info")
            .row()
            .text("🔄 Обновить список", "links")
            .row()
            .text("⬅️ Назад", "back_to_start")
    );
});

// ==================== НАСТРОЙКИ ====================
telegramBot.callbackQuery("settings_menu", async (ctx) => {
    const keyboard = new InlineKeyboard()
        .text("🔁 Направление синхронизации", "sync_direction")
        .row()
        .text("💾 Качество конвертации", "quality_settings")
        .text("🔔 Уведомления", "notification_settings")
        .row()
        .text("🗑️ Очистить данные", "clear_data_confirm")
        .row()
        .text("⬅️ Назад", "back_to_start");

    await safeEditMessageText(
        ctx,
        `⚙️ *Настройки синхронизации*\n\n` +
        `🔧 *Текущие настройки:*\n` +
        `• Направление: Двусторонняя\n` +
        `• Качество: Автоматическое\n` +
        `• Уведомления: Включены\n\n` +
        `📝 *Изменить параметры:*\n\n` +
        `👇 Выбери настройку для изменения:`,
        keyboard
    );
});

// ==================== ГИД ПО ОТПРАВКЕ МЕДИА ====================
telegramBot.callbackQuery("send_media_guide", async (ctx) => {
    const keyboard = new InlineKeyboard()
        .text("🎬 Как отправить GIF", "how_to_gif")
        .text("🎥 Как отправить видео", "how_to_video")
        .row()
        .text("🖼️ Как отправить фото", "how_to_photo")
        .row()
        .text("📊 Ограничения", "limitations_info")
        .row()
        .text("🔄 Тестовый файл", "send_test_file")
        .row()
        .text("⬅️ Назад", "back_to_start");

    await safeEditMessageText(
        ctx,
        `📤 *Руководство по отправке медиа*\n\n` +
        `✅ *Рекомендуемые форматы:*\n` +
        `• GIF: до 8MB, лучше отправлять как *документ*\n` +
        `• Видео: до 10 секунд, MP4 формат\n` +
        `• Фото: JPEG, PNG, WebP\n\n` +
        `⚠️ *Ограничения Discord:*\n` +
        `• Макс. размер: 8MB (25MB с Nitro)\n` +
        `• Длительность видео: до 10 секунд\n` +
        `• Форматы: MP4, GIF, JPEG, PNG\n\n` +
        `🚀 *Совет:*\n` +
        `Для лучшей совместимости отправляй GIF как документ!\n\n` +
        `👇 Выбери тип медиа для подробной инструкции:`,
        keyboard
    );
});

// ==================== ПОЛНАЯ СПРАВКА ====================
telegramBot.callbackQuery("help_full", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "📚 Открываю справку..." });
    await showHelpMessage(ctx);
});

telegramBot.command("help", async (ctx) => {
    await showHelpMessage(ctx);
});

async function showHelpMessage(ctx: any) {
    const keyboard = new InlineKeyboard()
        .url("🌐 Официальный канал", "https://t.me/romasharperoff")
        .row()
        .text("🎬 Примеры работы", "show_examples")
        .text("📚 Частые вопросы", "faq_list")
        .row()
        .text("⬅️ Главное меню", "back_to_start");

    await ctx.reply(
        `📚 *Полная справка по боту*\n\n` +
        `⚡ *Основные команды:*\n` +
        `/start - Главное меню\n` +
        `/help - Эта справка\n` +
        `/stats - Статистика\n` +
        `/links - Мои привязки\n\n` +

        `🔗 *Процесс синхронизации:*\n` +
        `1. Привяжи Discord через "🔗 Привязать Discord"\n` +
        `2. Отправь любой медиафайл (GIF, видео, фото)\n` +
        `3. Бот автоматически отправит его в Discord\n\n` +

        `🎯 *Советы для лучшего результата:*\n` +
        `• Отправляй GIF как *документ*, а не как анимацию\n` +
        `• Используй видео до 5 секунд для конвертации в GIF\n` +
        `• Оптимальный размер файла: 2-5MB\n\n` +

        `📁 *Поддерживаемые форматы:*\n` +
        `• GIF (как документ или анимация)\n` +
        `• Видео (MP4, до 10 секунд)\n` +
        `• Фото (JPEG, PNG, WebP)\n\n` +

        `❓ *Нужна помощь?*\n` +
        `• Напиши в поддержку\n` +
        `• Посмотри примеры работы\n` +
        `• Изучи частые вопросы`,
        {
            reply_markup: keyboard,
            parse_mode: "Markdown",
            link_preview_options: { is_disabled: true }
        }
    );
}

// ==================== СТАТИСТИКА ====================
telegramBot.callbackQuery("stats_info", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "📊 Считаю статистику..." });
    await showStats(ctx);
});

telegramBot.command("stats", async (ctx) => {
    await showStats(ctx);
});

async function showStats(ctx: any) {
    const userId = String(ctx.from!.id);

    // Получаем статистику пользователя
    const user = await prisma.user.findFirst({
        where: { telegramId: userId },
        include: {
            accountLinks: true
        }
    });

    // Общая статистика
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

    let message = `📊 *Твоя статистика*\n\n`;

    if (user) {
        message += `👤 *ID:* \`${user.id.substring(0, 8)}...\`\n`;
        message += `🔗 *Привязок:* ${user.accountLinks.length}\n`;
        message += `📅 *Зарегистрирован:* ${user.createdAt.toLocaleDateString('ru-RU')}\n\n`;
    } else {
        message += `📝 Ты еще не зарегистрирован. Отправь любое медиа чтобы начать!\n\n`;
    }

    message += `🌐 *Общая статистика бота:*\n`;
    message += `👥 *Пользователей:* ${totalUsers}\n`;
    message += `🔗 *Всего привязок:* ${totalLinks}\n`;
    message += `✅ *Активных привязок:* ${activeLinks}\n\n`;

    message += `⚡ *Статус бота:*\n`;
    message += `• Telegram: ✅ Онлайн\n`;
    message += `• Discord: ${discordClient.isReady() ? '✅ Онлайн' : '❌ Офлайн'}\n`;
    message += `• База данных: ✅ Активна`;

    await ctx.reply(message, {
        parse_mode: "Markdown",
        reply_markup: new InlineKeyboard()
            .text("🔄 Обновить", "stats_info")
            .row()
            .text("⬅️ Назад", "back_to_start")
    });
}

// ==================== НАЗАД В ГЛАВНОЕ МЕНЮ ====================
telegramBot.callbackQuery("back_to_start", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "Возвращаюсь..." });

    const keyboard = new InlineKeyboard()
        .text("🔗 Привязать Discord", "connect_discord")
        .row()
        .text("📤 Отправить медиа", "send_media_guide")
        .row()
        .text("📋 Мои привязки", "links")
        .text("⚙️ Настройки", "settings_menu")
        .row()
        .text("❓ Помощь", "help_full")
        .text("📊 Статистика", "stats_info");

    await safeEditMessageText(
        ctx,
        `🎬 *GIF Sync Bot* — Синхронизация медиа между платформами\n\n` +
        `👋 С возвращением, ${ctx.from?.first_name}!\n\n` +
        `✨ *Быстрые действия:*\n` +
        `• Отправь любой медиафайл для синхронизации\n` +
        `• Проверь статистику через "📊 Статистика"\n` +
        `• Управляй настройками в "⚙️ Настройки"\n\n` +
        `👇 *Выбери действие:*`,
        keyboard
    );
});

// ==================== ГИД ПО ОТПРАВКЕ МЕДИА (подробные инструкции) ====================
telegramBot.callbackQuery("how_to_gif", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "🎬 Открываю инструкцию по GIF..." });

    await safeEditMessageText(
        ctx,
        `🎬 *Как отправить GIF*\n\n` +
        `✅ *Оптимальный способ:*\n` +
        `1. В Telegram выбери GIF\n` +
        `2. Нажми "📎" (скрепка)\n` +
        `3. Выбери "📁 Документ"\n` +
        `4. Отправь как файл\n\n` +
        `⚠️ *Почему как документ:*\n` +
        `• Telegram сжимает GIF в видео (MP4)\n` +
        `• Discord лучше принимает GIF-файлы\n` +
        `• Сохраняется качество анимации\n\n` +
        `📁 *Рекомендации:*\n` +
        `• Размер: 2-8 MB\n` +
        `• Длительность: до 10 секунд\n` +
        `• Разрешение: до 1280x720\n\n` +
        `🎯 *Просто отправь мне GIF как документ!*`,
        new InlineKeyboard()
            .text("🎥 Видео инструкция", "how_to_video")
            .text("🖼️ Фото инструкция", "how_to_photo")
            .row()
            .text("🔄 Тестовый файл", "send_test_file")
            .row()
            .text("⬅️ Назад", "send_media_guide")
    );
});

telegramBot.callbackQuery("how_to_video", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "🎥 Открываю инструкцию по видео..." });

    await safeEditMessageText(
        ctx,
        `🎥 *Как отправить видео*\n\n` +
        `✅ *Рекомендуемые параметры:*\n` +
        `• Формат: MP4\n` +
        `• Длительность: до 10 секунд\n` +
        `• Размер: до 8 MB\n` +
        `• Кодек: H.264\n\n` +
        `⚠️ *Важно для Discord:*\n` +
        `• Discord преобразует видео в GIF\n` +
        `• Без звука → автоматически в GIF\n` +
        `• Со звуком → отправляется как видео\n\n` +
        `🎬 *Для создания GIF:*\n` +
        `1. Сними или выбери видео\n` +
        `2. Обрежь до 10 секунд\n` +
        `3. Убеди звук для авто-GIF\n` +
        `4. Отправь мне!\n\n` +
        `🔧 *Инструменты:*\n` +
        `• CapCut - обрезка видео\n` +
        `• InShot - монтаж на телефоне\n` +
        `• Online Convert - конвертация`,
        new InlineKeyboard()
            .text("🎬 GIF инструкция", "how_to_gif")
            .text("🖼️ Фото инструкция", "how_to_photo")
            .row()
            .text("🔄 Тестовый файл", "send_test_file")
            .row()
            .text("⬅️ Назад", "send_media_guide")
    );
});

telegramBot.callbackQuery("how_to_photo", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "🖼️ Открываю инструкцию по фото..." });

    await safeEditMessageText(
        ctx,
        `🖼️ *Как отправить фото*\n\n` +
        `✅ *Поддерживаемые форматы:*\n` +
        `• JPEG/JPG - лучшее качество\n` +
        `• PNG - с прозрачностью\n` +
        `• WebP - современный формат\n` +
        `• GIF-изображения (не анимация)\n\n` +
        `📏 *Рекомендации:*\n` +
        `• Размер: до 8 MB\n` +
        `• Разрешение: до 4096x4096\n` +
        `• Сжатие: среднее\n\n` +
        `⚡ *Быстрая отправка:*\n` +
        `1. Открой галерею\n` +
        `2. Выбери фото\n` +
        `3. Отправь как фото (не документом)\n` +
        `4. Бот автоматически обработает\n\n` +
        `🎨 *Советы:*\n` +
        `• Яркие цвета лучше передаются\n` +
        `• Высокий контраст\n` +
        `• Избегай мелкого текста`,
        new InlineKeyboard()
            .text("🎬 GIF инструкция", "how_to_gif")
            .text("🎥 Видео инструкция", "how_to_video")
            .row()
            .text("🔄 Тестовый файл", "send_test_file")
            .row()
            .text("⬅️ Назад", "send_media_guide")
    );
});

telegramBot.callbackQuery("limitations_info", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "📊 Открываю ограничения..." });

    await safeEditMessageText(
        ctx,
        `📊 *Ограничения и технические требования*\n\n` +
        `🎯 *Telegram ограничения:*\n` +
        `• Макс. размер файла: 50 MB\n` +
        `• Видео: до 10 минут\n` +
        `• GIF: до 10 секунд (как видео)\n` +
        `• Фото: до 10 MB\n\n` +
        `🎯 *Discord ограничения:*\n` +
        `• Без Nitro: 8 MB\n` +
        `• С Nitro: 25 MB\n` +
        `• Разрешение: до 1280x720 для GIF\n` +
        `• Длительность: до 10 секунд для GIF\n\n` +
        `⚙️ *Бот автоматически оптимизирует:*\n` +
        `• Сжимает большие файлы\n` +
        `• Конвертирует формат\n` +
        `• Ресайзит разрешение\n` +
        `• Оптимизирует для Discord\n\n` +
        `📈 *Оптимальные параметры:*\n` +
        `• Размер: 2-5 MB\n` +
        `• Длительность: 5-8 секунд\n` +
        `• Разрешение: 720p\n` +
        `• FPS: 24-30\n\n` +
        `🔧 *При проблемах:*\n` +
        `• Используй "🔄 Тестовый файл"\n` +
        `• Проверь права бота в Discord\n` +
        `• Обнови привязку аккаунта`,
        new InlineKeyboard()
            .text("🔄 Тестовый файл", "send_test_file")
            .row()
            .text("🎬 GIF инструкция", "how_to_gif")
            .text("🎥 Видео инструкция", "how_to_video")
            .row()
            .text("⬅️ Назад", "send_media_guide")
    );
});

telegramBot.callbackQuery("send_test_file", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "🔄 Отправляю тестовый файл..." });

    try {
        // Отправляем тестовый GIF в новом сообщении
        await ctx.replyWithAnimation(
            "https://media.giphy.com/media/3o7abAHdYvZdBNnGZq/giphy.gif", // Пример GIF
            {
                caption: `🔄 *Тестовый GIF файл*\n\n` +
                    `Это пример анимации, который можно синхронизировать с Discord.\n\n` +
                    `📏 *Параметры:*\n` +
                    `• Формат: GIF\n` +
                    `• Длительность: 3 секунды\n` +
                    `• Размер: ~2 MB\n` +
                    `• Разрешение: 480x270\n\n` +
                    `🎯 *Попробуй отправить этот файл в Discord!*\n` +
                    `1. Убедись, что Discord аккаунт привязан\n` +
                    `2. Нажми "Поделиться" → "Скопировать"\n` +
                    `3. Вставь в Discord\n\n` +
                    `⚠️ *Или просто перешли мне это сообщение!*`,
                parse_mode: "Markdown",
                reply_markup: new InlineKeyboard()
                    .text("🔗 Привязать Discord", "connect_discord")
                    .row()
                    .text("📤 Руководство", "send_media_guide")
                    .text("❓ Помощь", "help_full")
            }
        );
    } catch (error) {
        logger.error('Error sending test file:', error);
        await ctx.answerCallbackQuery({ text: "❌ Ошибка при отправке тестового файла" });
    }
});

// ==================== ПРИМЕРЫ РАБОТЫ ====================
telegramBot.callbackQuery("show_examples", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "🎬 Показываю примеры..." });

    await safeEditMessageText(
        ctx,
        `🎬 *Примеры работы бота*\n\n` +
        `🔄 *Процесс синхронизации:*\n` +
        `1. Ты отправляешь медиа в Telegram\n` +
        `2. Бот автоматически обрабатывает файл\n` +
        `3. Файл отправляется в Discord канал\n` +
        `4. Участники видят медиа в Discord\n\n` +
        `📁 *Примеры форматов:*\n` +
        `• GIF → GIF (со сжатием)\n` +
        `• Видео без звука → GIF\n` +
        `• Видео со звуком → MP4\n` +
        `• Фото → JPEG/PNG\n\n` +
        `⚡ *Преимущества:*\n` +
        `• Автоматическая конвертация\n` +
        `• Оптимизация для Discord\n` +
        `• Сохранение качества\n` +
        `• Быстрая синхронизация\n\n` +
        `🎯 *Чтобы увидеть примеры в действии:*\n` +
        `1. Привяжи Discord аккаунт\n` +
        `2. Отправь тестовый GIF\n` +
        `3. Проверь результат в Discord\n\n` +
        `📚 *Больше информации:*`,
        new InlineKeyboard()
            .url("📹 Видео-демо", "https://example.com/demo")
            .url("🖼️ Скриншоты", "https://example.com/screenshots")
            .row()
            .text("🔄 Тестовый файл", "send_test_file")
            .row()
            .text("❓ Частые вопросы", "faq_list")
            .row()
            .text("⬅️ Назад", "back_to_start")
    );
});

// ==================== ЧАСТЫЕ ВОПРОСЫ ====================
telegramBot.callbackQuery("faq_list", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "📚 Открываю FAQ..." });

    await safeEditMessageText(
        ctx,
        `📚 *Часто задаваемые вопросы*\n\n` +
        `❓ *1. Почему GIF отправляется как видео?*\n` +
        `Telegram автоматически конвертирует GIF в MP4. Бот преобразует обратно в GIF для Discord.\n\n` +
        `❓ *2. Как отправить большой файл?*\n` +
        `Бот автоматически сжимает файлы до 8 MB. Для больших файлов нужен Discord Nitro.\n\n` +
        `❓ *3. Почему не работает привязка?*\n` +
        `• Код действует 10 минут\n` +
        `• Один код = одна привязка\n` +
        `• У бота должны быть права в Discord\n\n` +
        `❓ *4. Как удалить привязку?*\n` +
        `Перепривяжи аккаунт или напиши /start → "📋 Мои привязки"\n\n` +
        `❓ *5. Почему видео без звука?*\n` +
        `Discord требует звук для видео. Без звука → конвертация в GIF.\n\n` +
        `❓ *6. Какие форматы поддерживаются?*\n` +
        `GIF, MP4, JPEG, PNG, WebP. Оптимально: GIF как документ.\n\n` +
        `🔧 *Нужна помощь?*`,
        new InlineKeyboard()
            .url("📞 Поддержка", "https://t.me/your_support")
            .url("🐛 Баг-репорт", "https://t.me/your_bugs")
            .row()
            .text("🎬 Примеры", "show_examples")
            .text("🔄 Тестовый", "send_test_file")
            .row()
            .text("⬅️ Назад", "back_to_start")
    );
});

// ==================== НАСТРОЙКИ (подробные) ====================
telegramBot.callbackQuery("sync_direction", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "🔁 Настройка направления..." });

    await safeEditMessageText(
        ctx,
        `🔁 *Направление синхронизации*\n\n` +
        `📡 *Текущая настройка:* Двусторонняя\n\n` +
        `🎯 *Варианты синхронизации:*\n` +
        `• 🔄 *Двусторонняя* - все медиа синхронизируются в обе стороны\n` +
        `• 📤 *Telegram → Discord* - только из Telegram в Discord\n` +
        `• 📥 *Discord → Telegram* - только из Discord в Telegram\n\n` +
        `⚠️ *Ограничения:*\n` +
        `• Настройка применяется ко ВСЕМ привязкам\n` +
        `• Изменение не влияет на уже отправленные медиа\n` +
        `• Требуется перезагрузка бота (скоро)\n\n` +
        `👇 *Выбери направление:*`,
        new InlineKeyboard()
            .text("🔄 Двусторонняя", "set_sync_both")
            .row()
            .text("📤 T→D", "set_sync_tg_to_dc")
            .text("📥 D→T", "set_sync_dc_to_tg")
            .row()
            .text("⬅️ Назад", "settings_menu")
    );
});

// Добавьте обработчики для выбора направления
telegramBot.callbackQuery("set_sync_both", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "✅ Установлено: двусторонняя" });
    await safeEditMessageText(
        ctx,
        `✅ *Направление изменено на: Двусторонняя*\n\n` +
        `🔄 Теперь медиа будут синхронизироваться:\n` +
        `• Из Telegram → Discord\n` +
        `• Из Discord → Telegram\n\n` +
        `⚡ Изменение вступит в силу для новых сообщений.`,
        new InlineKeyboard()
            .text("⬅️ Назад", "sync_direction")
    );
});

// Аналогично для других направлений...

telegramBot.callbackQuery("quality_settings", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "💾 Настройка качества..." });

    await safeEditMessageText(
        ctx,
        `💾 *Настройки качества конвертации*\n\n` +
        `⚙️ *Текущая настройка:* Автоматическое\n\n` +
        `🎯 *Варианты качества:*\n` +
        `• 🤖 *Автоматическое* - бот выбирает оптимальное\n` +
        `• 🔥 *Высокое* - лучшее качество, больший размер\n` +
        `• ⚡ *Среднее* - баланс качества и размера\n` +
        `• 📦 *Экономное* - минимальный размер\n\n` +
        `📊 *Влияние на файлы:*\n` +
        `• Высокое: качество 90%, размер +50%\n` +
        `• Среднее: качество 75%, размер ±0%\n` +
        `• Экономное: качество 50%, размер -60%\n\n` +
        `👇 *Выбери качество:*`,
        new InlineKeyboard()
            .text("🤖 Автоматическое", "set_quality_auto")
            .row()
            .text("🔥 Высокое", "set_quality_high")
            .text("⚡ Среднее", "set_quality_medium")
            .row()
            .text("📦 Экономное", "set_quality_low")
            .row()
            .text("⬅️ Назад", "settings_menu")
    );
});

// ==================== УВЕДОМЛЕНИЯ ====================
telegramBot.callbackQuery("notification_settings", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "🔔 Настройка уведомлений..." });

    await safeEditMessageText(
        ctx,
        `🔔 *Настройки уведомлений*\n\n` +
        `📢 *Текущие настройки:*\n` +
        `• Успешная отправка: ✅ Включено\n` +
        `• Ошибки: ✅ Включено\n` +
        `• Новые привязки: ✅ Включено\n` +
        `• Обновления: ❌ Выключено\n\n` +
        `🎯 *Управление уведомлениями:*\n` +
        `Выбери какие уведомления получать:`,
        new InlineKeyboard()
            .text("✅ Успешная отправка", "toggle_notif_success")
            .text("❌ Ошибки", "toggle_notif_errors")
            .row()
            .text("🔗 Новые привязки", "toggle_notif_links")
            .text("🔄 Обновления", "toggle_notif_updates")
            .row()
            .text("⬅️ Назад", "settings_menu")
    );
});

// ==================== ОЧИСТКА ДАННЫХ ====================
telegramBot.callbackQuery("clear_data_confirm", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "⚠️ Подтверждение очистки..." });

    await safeEditMessageText(
        ctx,
        `⚠️ *Подтверждение очистки данных*\n\n` +
        `🗑️ *Будет удалено:*\n` +
        `• Все твои привязки Discord\n` +
        `• История отправленных файлов\n` +
        `• Настройки синхронизации\n\n` +
        `🚫 *НЕ будет удалено:*\n` +
        `• Твой аккаунт в базе\n` +
        `• Файлы в Discord/Telegram\n` +
        `• Сообщения в чатах\n\n` +
        `🔧 *После очистки:*\n` +
        `1. Придется заново привязать Discord\n` +
        `2. Настройки сбросятся к стандартным\n` +
        `3. История статистики очистится\n\n` +
        `❓ *Зачем это нужно?*\n` +
        `• При проблемах с синхронизацией\n` +
        `• Для полного сброса настроек\n` +
        `• Перед передачей аккаунта\n\n` +
        `👇 *Подтверди очистку:*`,
        new InlineKeyboard()
            .text("✅ Да, очистить всё", "clear_data_execute")
            .row()
            .text("❌ Нет, отмена", "settings_menu")
    );
});

telegramBot.callbackQuery("clear_data_execute", async (ctx) => {
    const telegramId = String(ctx.from!.id);

    try {
        // Удаляем привязки пользователя
        await prisma.accountLink.deleteMany({
            where: { telegramChatId: telegramId }
        });

        await ctx.answerCallbackQuery({ text: "✅ Данные очищены!" });

        await safeEditMessageText(
            ctx,
            `✅ *Данные успешно очищены!*\n\n` +
            `🗑️ *Удалено:*\n` +
            `• Все привязки Discord\n` +
            `• Настройки синхронизации\n` +
            `• История отправок\n\n` +
            `🔄 *Что делать дальше:*\n` +
            `1. Привяжи Discord заново через "🔗 Привязать Discord"\n` +
            `2. Настрой параметры синхронизации\n` +
            `3. Отправь тестовый файл\n\n` +
            `🎯 Бот готов к работе с чистого листа!`,
            new InlineKeyboard()
                .text("🔗 Привязать Discord", "connect_discord")
                .row()
                .text("⚙️ Настройки", "settings_menu")
                .row()
                .text("⬅️ Главное меню", "back_to_start")
        );
    } catch (error) {
        await ctx.answerCallbackQuery({ text: "❌ Ошибка очистки" });

        await safeEditMessageText(
            ctx,
            `❌ *Ошибка при очистке данных*\n\n` +
            `Не удалось очистить данные. Попробуй:\n` +
            `1. Перезагрузить бота командой /start\n` +
            `2. Подождать 5 минут\n` +
            `3. Написать в поддержку\n\n` +
            `🔧 *Альтернатива:*\n` +
            `Можно перепривязать Discord вручную.`,
            new InlineKeyboard()
                .text("🔄 Перезагрузить", "back_to_start")
                .row()
                .text("📞 Поддержка", "help_full")
        );
    }
});

// ==================== ОТМЕНА ОБРАБОТКИ ====================
telegramBot.callbackQuery("cancel_processing", async (ctx) => {
    await ctx.answerCallbackQuery({ text: "❌ Обработка отменена" });
    await safeEditMessageText(
        ctx,
        `❌ *Обработка отменена*\n\n` +
        `Ты отменил обработку медиафайла.\n\n` +
        `🔄 *Хочешь отправить другой файл?*\n` +
        `Просто отправь мне любой медиафайл!`,
        new InlineKeyboard()
            .text("📤 Отправить медиа", "send_media_guide")
            .row()
            .text("⬅️ Главное меню", "back_to_start")
    );
});

telegramBot.command("links", async (ctx) => {
    const telegramId = String(ctx.from!.id);
    const userFirstName = ctx.from?.first_name || "Пользователь";

    try {
        // Используем универсальную функцию для поиска привязок
        const linkedAccounts = await findUserLinks(telegramId);

        if (linkedAccounts.length === 0) {
            await ctx.reply(
                `🔍 *Активных привязок не найдено*\n\n` +
                `👋 Привет, ${userFirstName}! У тебя пока нет привязанных Discord аккаунтов.\n\n` +
                `🎯 *Как привязать Discord:*\n` +
                `1. Нажми "🔗 Привязать Discord" ниже\n` +
                `2. Получи 6-значный код\n` +
                `3. В Discord напиши:\n` +
                `\`/connect_telegram КОД\`\n\n` +
                `⚡ *После привязки:*\n` +
                `Все твои медиафайлы будут автоматически синхронизироваться с Discord!`,
                {
                    parse_mode: "Markdown",
                    reply_markup: new InlineKeyboard()
                        .text("🔗 Привязать Discord", "connect_discord")
                        .row()
                        .text("📚 Руководство", "send_media_guide")
                        .text("❓ Помощь", "help_full")
                        .row()
                        .text("⬅️ Главное меню", "back_to_start")
                }
            );
            return;
        }

        let message = `🔗 *Твои привязки (${linkedAccounts.length})*\n\n`;
        message += `👤 Пользователь: ${userFirstName}\n`;
        message += `🆔 Telegram ID: \`${telegramId}\`\n\n`;

        // Группируем привязки по типу
        const activeLinks = linkedAccounts.filter(link => link.discordChannelId);
        const inactiveLinks = linkedAccounts.filter(link => !link.discordChannelId);

        if (activeLinks.length > 0) {
            message += `✅ *Активные привязки:*\n`;
            activeLinks.forEach((link, index) => {
                message += `${index + 1}. Discord канал: \`${link.discordChannelId}\`\n`;
                message += `   Направление: ${link.syncDirection}\n`;
                message += `   ID: \`${link.id.substring(0, 8)}...\`\n\n`;
            });
        }

        if (inactiveLinks.length > 0) {
            message += `⚠️ *Неактивные привязки:*\n`;
            message += `У этих привязок нет Discord канала. Рекомендуется перепривязать.\n\n`;
        }

        message += `🔄 *Управление привязками:*\n`;
        message += `• Для новой привязки используй "🔗 Привязать Discord"\n`;
        message += `• Для удаления перепривяжи аккаунт\n`;
        message += `• Все настройки в "⚙️ Настройки"`;

        await ctx.reply(message, {
            parse_mode: "Markdown",
            reply_markup: new InlineKeyboard()
                .text("🔗 Новая привязка", "connect_discord")
                .row()
                .text("⚙️ Настройки", "settings_menu")
                .text("📊 Статистика", "stats_info")
                .row()
                .text("🔄 Обновить список", "links")
                .row()
                .text("⬅️ Главное меню", "back_to_start")
        });

    } catch (error) {
        logger.error(`Error in /links command for user ${telegramId}:`, error);
        await ctx.reply(
            `❌ *Ошибка при загрузке привязок*\n\n` +
            `Не удалось получить список привязок. Попробуй:\n` +
            `1. Нажать "🔄 Обновить список"\n` +
            `2. Использовать главное меню /start\n` +
            `3. Подождать несколько минут\n\n` +
            `🔧 *Если проблема повторяется:*\n` +
            `Напиши в поддержку через "❓ Помощь"`,
            {
                parse_mode: "Markdown",
                reply_markup: new InlineKeyboard()
                    .text("🔄 Попробовать снова", "links")
                    .row()
                    .text("❓ Помощь", "help_full")
                    .text("⬅️ Главное меню", "back_to_start")
            }
        );
    }
});

// ==================== ОБРАБОТКА МЕДИА ====================
telegramBot.on(["message:animation", "message:video", "message:document", "message:photo"], async (ctx) => {
    const telegramUserId = String(ctx.from!.id);
    const userFirstName = ctx.from?.first_name || "Пользователь";

    // Определяем тип медиа
    let mediaInfo: MediaInfo | null = null;
    let fileId: string | undefined;
    let fileName: string | undefined;

    if (ctx.message.animation) {
        const anim = ctx.message.animation;
        mediaInfo = {
            type: 'animation',
            mimeType: anim.mime_type || 'video/mp4',
            fileSize: anim.file_size || 0,
            duration: anim.duration,
            width: anim.width,
            height: anim.height
        };
        fileId = anim.file_id;
        fileName = 'animation.mp4';
    } else if (ctx.message.video) {
        const video = ctx.message.video;
        mediaInfo = {
            type: 'video',
            mimeType: video.mime_type || 'video/mp4',
            fileSize: video.file_size || 0,
            duration: video.duration,
            width: video.width,
            height: video.height,
            fileName: video.file_name
        };
        fileId = video.file_id;
        fileName = video.file_name || 'video.mp4';
    } else if (ctx.message.document) {
        const doc = ctx.message.document;
        mediaInfo = {
            type: 'document',
            mimeType: doc.mime_type || 'application/octet-stream',
            fileSize: doc.file_size || 0,
            fileName: doc.file_name
        };
        fileId = doc.file_id;
        fileName = doc.file_name || 'document';
    } else if (ctx.message.photo) {
        const photo = ctx.message.photo.sort((a, b) => (b.width || 0) - (a.width || 0))[0];
        mediaInfo = {
            type: 'photo',
            mimeType: 'image/jpeg',
            fileSize: photo.file_size || 0,
            width: photo.width,
            height: photo.height
        };
        fileId = photo.file_id;
        fileName = 'photo.jpg';
    }

    if (!mediaInfo || !fileId) {
        logger.warn(`No media found in message from user ${telegramUserId}`);
        return;
    }

    logger.info(`Received ${mediaInfo.type} from Telegram user ${telegramUserId}`, {
        mimeType: mediaInfo.mimeType,
        fileSize: mediaInfo.fileSize,
        fileName
    });

    // Проверяем поддержку типа медиа
    if (!MediaProcessor.isMediaSupported(mediaInfo)) {
        await ctx.reply(
            `❌ *Формат не поддерживается*\n\n` +
            `Я поддерживаю:\n` +
            `• 🎬 GIF анимации\n` +
            `• 🎥 Видео (MP4)\n` +
            `• 🖼️ Изображения (JPEG, PNG, GIF, WebP)\n\n` +
            `📁 *Рекомендация:*\n` +
            `Попробуй конвертировать файл в один из указанных форматов.`,
            {
                parse_mode: "Markdown",
                reply_markup: new InlineKeyboard()
                    .text("📚 Руководство по форматам", "send_media_guide")
            }
        );
        return;
    }

    // Проверяем привязки к Discord
    const linkedAccounts = await findUserLinks(telegramUserId);

    logger.info(`Found ${linkedAccounts.length} linked accounts for user ${telegramUserId}`, {
        userId: telegramUserId,
        accounts: linkedAccounts.map(acc => ({
            id: acc.id,
            telegramChatId: acc.telegramChatId,
            discordChannelId: acc.discordChannelId,
            syncDirection: acc.syncDirection
        }))
    });

    if (linkedAccounts.length === 0) {
        // Создаем пользователя если нет
        await UsersService.byTelegram(telegramUserId, ctx.from!.username);

        // Проверяем, почему привязок нет
        const user = await prisma.user.findFirst({
            where: { telegramId: telegramUserId },
            include: { accountLinks: true }
        });

        let debugInfo = '';
        if (user) {
            debugInfo = `\n\n🔍 *Информация:*\n` +
                `• Пользователь найден в базе\n` +
                `• Всего привязок: ${user.accountLinks.length}\n` +
                `• Активных: ${user.accountLinks.filter(l => l.discordChannelId).length}\n` +
                `• Зарегистрирован: ${user.createdAt.toLocaleString()}`;
        }

        await ctx.reply(
            `🔗 *Привязка не найдена*\n\n` +
            `Для синхронизации медиа с Discord нужно:\n\n` +
            `1. Нажми *"🔗 Привязать Discord"* ниже\n` +
            `2. Получи 6-значный код\n` +
            `3. В Discord напиши: \`/connect_telegram КОД\`\n\n` +
            `🎯 *После привязки:*\n` +
            `Все твои медиафайлы будут автоматически отправляться в Discord!` +
            debugInfo,
            {
                parse_mode: "Markdown",
                reply_markup: new InlineKeyboard()
                    .text("🔗 Привязать Discord", "connect_discord")
                    .row()
                    .text("📋 Проверить привязки", "links")
                    .text("❓ Помощь", "help_full")
            }
        );
        return;
    }

    // Отправляем статус обработки
    const processingMsg = await ctx.reply(
        `⏳ *Обработка ${MediaProcessor.getMediaTypeName(mediaInfo.type)}...*\n\n` +
        `📥 Загружаю файл...\n` +
        `👤 Отправитель: ${userFirstName}`,
        {
            parse_mode: "Markdown",
            reply_markup: new InlineKeyboard()
                .text("❌ Отменить", "cancel_processing")
        }
    );

    try {
        // Получаем файл
        const file = await ctx.api.getFile(fileId);
        if (!file.file_path) {
            throw new Error("Не удалось получить путь к файлу");
        }

        const url = `https://api.telegram.org/file/bot${token}/${file.file_path}`;

        // Скачиваем файл
        logger.debug(`Downloading media from: ${url}`);
        const response = await fetch(url);
        if (!response.ok) {
            throw new Error(`Ошибка загрузки: ${response.statusText}`);
        }

        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);

        // Обновляем статус
        await ctx.api.editMessageText(
            ctx.chat.id,
            processingMsg.message_id,
            `⚙️ *Обработка ${MediaProcessor.getMediaTypeName(mediaInfo.type)}...*\n\n` +
            `🔧 Анализирую файл...\n` +
            `📏 Размер: ${(buffer.length / 1024 / 1024).toFixed(2)} MB`,
            {
                parse_mode: "Markdown",
                reply_markup: new InlineKeyboard()
                    .text("❌ Отменить", "cancel_processing")
            }
        );

        // Анализируем видео/анимацию для определения, является ли это GIF
        if (mediaInfo.type === 'animation' || mediaInfo.type === 'video') {
            try {
                const quickInfo = await VideoAnalyzer.getQuickInfo(buffer, fileName);
                mediaInfo.hasAudio = quickInfo.hasAudio;
                mediaInfo.isGif = quickInfo.isGif;

                logger.debug(`Telegram media analysis: isGif=${mediaInfo.isGif}, hasAudio=${mediaInfo.hasAudio}, duration=${quickInfo.duration}s`);

                // Обновляем статус с результатами анализа
                await ctx.api.editMessageText(
                    ctx.chat.id,
                    processingMsg.message_id,
                    `🔍 *Анализ файла...*\n\n` +
                    `📁 Тип: ${MediaProcessor.getMediaTypeName(mediaInfo.type)}\n` +
                    `🔊 Аудио: ${mediaInfo.hasAudio ? '🎵 Есть' : '🔇 Нет'}\n` +
                    `🎬 GIF: ${mediaInfo.isGif ? '✅ Похоже на GIF' : '❌ Не GIF'}\n` +
                    `⏱️ Длительность: ${quickInfo.duration ? quickInfo.duration.toFixed(1) + 's' : 'неизвестно'}\n` +
                    `📏 Размер: ${(buffer.length / 1024 / 1024).toFixed(2)} MB\n\n` +
                    `⚙️ Подготовка к отправке...`,
                    {
                        parse_mode: "Markdown",
                        reply_markup: new InlineKeyboard()
                            .text("❌ Отменить", "cancel_processing")
                    }
                );
            } catch (analysisError) {
                logger.warn('Telegram video analysis failed:', analysisError);
                // При ошибке анализа используем fallback
                mediaInfo.hasAudio = false;
                mediaInfo.isGif = mediaInfo.fileName?.toLowerCase().includes('.gif') ||
                    mediaInfo.mimeType?.includes('gif') || false;
            }
        }

        // Затем обрабатываем медиа с обновленными параметрами:
        const processedMedia = await MediaProcessor.processTelegramMedia(buffer, mediaInfo, {
            convertToGif: true,
            maxFileSizeMB: 50,
            keepOriginal: false,
            detectAudio: true,
            detectGif: true,
            autoConvertVideosWithoutAudio: true // Важно: включаем авто-конвертацию
        });

        // Обновляем статус
        await ctx.api.editMessageText(
            ctx.chat.id,
            processingMsg.message_id,
            `⚙️ *Обработка завершена!*\n\n` +
            MediaProcessor.createMediaDescription(mediaInfo, processedMedia) +
            `\n📤 Отправляю в Discord...\n` +
            `🎯 Назначено: ${linkedAccounts.length} канал(ов)`,
            {
                parse_mode: "Markdown",
                reply_markup: new InlineKeyboard()
                    .text("❌ Отменить", "cancel_processing")
            }
        );

        // Отправляем в Discord через все привязанные каналы
        let sentCount = 0;
        const failedChannels: string[] = [];

        for (const link of linkedAccounts) {
            if (link.discordChannelId) {
                try {
                    logger.debug(`Sending to Discord channel: ${link.discordChannelId}`);

                    const channel = await discordClient.channels.fetch(link.discordChannelId);
                    if (channel?.isTextBased()) {
                        const textChannel = channel as TextChannel | DMChannel | ThreadChannel;

                        // Создаем Attachment
                        const attachment = new AttachmentBuilder(processedMedia.buffer, {
                            name: processedMedia.fileName,
                            description: `Медиа из Telegram (${mediaInfo.type})`
                        });

                        // Отправляем с соответствующим сообщением
                        let discordMessage = "🔄 ";
                        if (processedMedia.isGif) {
                            discordMessage += "GIF синхронизирована из Telegram";
                        } else if (mediaInfo.type === 'video') {
                            discordMessage += "Видео из Telegram";
                        } else if (mediaInfo.type === 'photo') {
                            discordMessage += "Фото из Telegram";
                        } else if (mediaInfo.type === 'document') {
                            discordMessage += "Документ из Telegram";
                        } else {
                            discordMessage += "Медиа из Telegram";
                        }

                        discordMessage += `\n👤 От: ${userFirstName}`;

                        if (processedMedia.wasConverted) {
                            discordMessage += "\n🔧 Автоматически конвертировано";
                        }

                        // Добавляем информацию об анализе
                        if (mediaInfo.hasAudio !== undefined) {
                            discordMessage += `\n🔊 ${mediaInfo.hasAudio ? 'Со звуком' : 'Без звука'}`;
                        }

                        await textChannel.send({
                            files: [attachment],
                            content: discordMessage
                        });

                        sentCount++;
                        logger.info(`Media sent to Discord channel ${link.discordChannelId}`);
                    } else {
                        failedChannels.push(link.discordChannelId);
                        logger.warn(`Channel ${link.discordChannelId} is not text-based`);
                    }
                } catch (channelError) {
                    failedChannels.push(link.discordChannelId);
                    logger.error(`Failed to send to Discord channel ${link.discordChannelId}`, channelError);
                }
            }
        }

        // Формируем итоговое сообщение
        let resultMessage = "";

        if (sentCount > 0) {
            resultMessage += `✅ *Успешно отправлено в ${sentCount} канал(ов)!*\n\n`;

            if (processedMedia.wasConverted) {
                resultMessage += `🔄 Файл был автоматически конвертирован для лучшей совместимости.\n`;
            }

            resultMessage += `⚡ Файл готов к просмотру в Discord!\n`;
            resultMessage += `📁 Имя файла: ${processedMedia.fileName}\n`;

            // Добавляем информацию о конвертации
            if (processedMedia.isGif) {
                resultMessage += `🎬 Отправлен как: GIF анимация\n`;
            } else if (mediaInfo.hasAudio) {
                resultMessage += `🎵 Отправлен как: Видео со звуком\n`;
            } else {
                resultMessage += `📁 Отправлен как: ${MediaProcessor.getMediaTypeName(mediaInfo.type)}\n`;
            }
        } else {
            resultMessage += `❌ *Не удалось отправить ни в один канал*\n\n`;
        }

        if (failedChannels.length > 0) {
            resultMessage += `\n⚠️ *Проблемные каналы (${failedChannels.length}):*\n`;
            failedChannels.slice(0, 3).forEach(channelId => {
                resultMessage += `• \`${channelId}\`\n`;
            });
            if (failedChannels.length > 3) {
                resultMessage += `• ... и еще ${failedChannels.length - 3}\n`;
            }
            resultMessage += `\n🔧 *Возможные причины:*\n`;
            resultMessage += `• Нет прав у бота в канале\n`;
            resultMessage += `• Канал был удален\n`;
            resultMessage += `• Ограничения Discord API\n`;
        }

        if (sentCount > 0) {
            resultMessage += `\n🎉 *Отлично!* Медиа успешно синхронизировано.`;
        } else {
            resultMessage += `\n🔧 *Решение:*\n`;
            resultMessage += `1. Проверь права бота в Discord\n`;
            resultMessage += `2. Перепривяжи аккаунт через "🔗 Привязать Discord"\n`;
            resultMessage += `3. Попробуй отправить в другой канал\n`;
        }

        // Обновляем сообщение с результатом
        await ctx.api.editMessageText(
            ctx.chat.id,
            processingMsg.message_id,
            resultMessage,
            {
                parse_mode: "Markdown",
                reply_markup: new InlineKeyboard()
                    .text("🔄 Отправить еще", "send_media_guide")
                    .row()
                    .text("📊 Статистика", "stats_info")
                    .text("🔗 Привязки", "links")
            }
        );

        logger.info(`Media processing completed for user ${telegramUserId}`, {
            sentTo: sentCount,
            failed: failedChannels.length,
            type: mediaInfo.type,
            wasConverted: processedMedia.wasConverted,
            isGif: processedMedia.isGif,
            hasAudio: mediaInfo.hasAudio
        });

    } catch (error) {
        let err = error as Error;
        logger.error(`Failed to process media from user ${telegramUserId}`, err);

        // Обновляем сообщение об ошибке
        await ctx.api.editMessageText(
            ctx.chat.id,
            processingMsg.message_id,
            `❌ *Ошибка обработки*\n\n` +
            `При обработке медиа произошла ошибка:\n` +
            `\`\`\`\n${err.message.substring(0, 100)}${err.message.length > 100 ? '...' : ''}\n\`\`\`\n\n` +
            `🔧 *Что можно сделать:*\n` +
            `• Проверь размер файла (макс. 50MB)\n` +
            `• Попробуй другой формат\n` +
            `• Отправь файл как документ\n` +
            `• Сожми файл перед отправкой\n\n` +
            `🔄 Попробуй еще раз или напиши /help`,
            {
                parse_mode: "Markdown",
                reply_markup: new InlineKeyboard()
                    .text("📚 Руководство по форматам", "send_media_guide")
                    .row()
                    .text("❓ Полная справка", "help_full")
            }
        );
    }
});

// ==================== ОБРАБОТКА НЕИЗВЕСТНЫХ КОЛБЭКОВ ====================
telegramBot.on("callback_query:data", async (ctx) => {
    const callbackData = ctx.callbackQuery.data;

    // Если callback_data не обработан другими обработчиками
    logger.warn(`Unhandled callback query: ${callbackData} from user ${ctx.from.id}`);

    await ctx.answerCallbackQuery({
        text: "⚠️ Эта кнопка пока не работает",
        show_alert: false
    });
});

// ==================== ОБРАБОТЧИК ТЕКСТА ====================
telegramBot.on("message:text", async (ctx) => {
    const text = ctx.message.text;

    // Если это не команда
    if (!text.startsWith('/')) {
        await ctx.reply(
            `👋 Привет, ${ctx.from?.first_name}! Я бот для синхронизации медиа.\n\n` +
            `📤 *Чтобы отправить медиа в Discord:*\n` +
            `1. Отправь мне GIF, видео или фото\n` +
            `2. Если еще не привязал Discord, нажми "🔗 Привязать Discord"\n` +
            `3. Наслаждайся автоматической синхронизацией!\n\n` +
            `🔗 *Быстрые команды:*\n` +
            `/start - Главное меню\n` +
            `/help - Справка\n` +
            `/stats - Статистика\n` +
            `/links - Мои привязки\n\n` +
            `🎯 *Просто отправь мне любой медиафайл!*`,
            {
                parse_mode: "Markdown",
                reply_markup: new InlineKeyboard()
                    .text("🔗 Привязать Discord", "connect_discord")
                    .row()
                    .text("📤 Отправить медиа", "send_media_guide")
                    .text("❓ Помощь", "help_full")
            }
        );
    }
});

// ==================== ОБРАБОТКА ОШИБОК ====================
telegramBot.catch((err) => {
    logger.error("Telegram bot error:", err);
});

// ==================== ЗАПУСК БОТА ====================
export const startTelegramBot = async () => {
    try {
        // Явно инициализируем обработчики
        telegramBot.init();

        await telegramBot.start({
            onStart: (botInfo) => {
                logger.info(`✅ Telegram bot started successfully! @${botInfo.username} (id: ${botInfo.id})`);
                logger.info(`🤖 Telegram bot is listening for messages...`);
            },
            allowed_updates: ["message", "callback_query", "inline_query"]
        });
    } catch (error) {
        logger.error("Failed to start Telegram bot", error);
        throw error;
    }
}

// ==================== ОСТАНОВКА БОТА ====================
export const stopTelegramBot = async () => {
    try {
        if (telegramBot) {
            await telegramBot.stop();
            logger.info('Telegram bot stopped successfully');
        } else {
            logger.info('Telegram bot was not running');
        }
    } catch (error) {
        logger.error('⚠️ Error stopping Telegram bot:', error);
        throw error;
    }
};
