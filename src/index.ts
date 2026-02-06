import { startDiscordBot } from "./bots/discord/discord.bot";
import { startTelegramBot, stopTelegramBot } from "./bots/telegram/telegram.bot";
import { prisma } from "./config/prisma";
import { logger } from "./utils/logger";
import { discordClient } from "./bots/discord/discord.bot";

// Обработка graceful shutdown
const shutdownSignals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
let isShuttingDown = false;
let shutdownTimeout: NodeJS.Timeout | null = null;

async function gracefulShutdown(signal: string) {
    if (isShuttingDown) return;

    isShuttingDown = true;
    logger.info(`🛑 Received ${signal}, starting graceful shutdown...`);

    // Очищаем возможные таймауты
    if (shutdownTimeout) {
        clearTimeout(shutdownTimeout);
    }

    // Устанавливаем таймаут на завершение (30 секунд максимум)
    shutdownTimeout = setTimeout(() => {
        logger.error('⚠️ Force shutdown after timeout');
        process.exit(1);
    }, 30000);

    try {
        // 1. Останавливаем Discord бота (если он запущен)
        logger.info('🤖 Stopping Discord bot...');
        if (discordClient && discordClient.user) {
            // Отключаем все слушатели событий
            discordClient.removeAllListeners();
            
            // Завершаем подключение
            discordClient.destroy();
            logger.info('✅ Discord bot stopped');
        } else {
            logger.info('📭 Discord bot was not running');
        }

        // 2. Останавливаем Telegram бота (если он запущен)
        logger.info('🤖 Stopping Telegram bot...');
        try {
            await stopTelegramBot();
            logger.info('✅ Telegram bot stopped');
        } catch (telegramError) {
            logger.warn('⚠️ Error stopping Telegram bot, trying alternative method:', telegramError);
            
            // Альтернативный способ остановки Telegram бота
            if (process.env.TELEGRAM_BOT_TOKEN) {
                logger.info('🔄 Trying to stop Telegram bot via API...');
                try {
                    // Отправляем запрос на остановку бота
                    await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/close`);
                    logger.info('✅ Telegram bot stopped via API');
                } catch (apiError) {
                    logger.error('❌ Failed to stop Telegram bot via API:', apiError);
                }
            }
        }

        // 3. Закрываем подключение к базе данных
        logger.info('🗄️ Disconnecting from database...');
        try {
            await prisma.$disconnect();
            logger.info('✅ Database disconnected');
        } catch (dbError) {
            logger.warn('⚠️ Error disconnecting from database:', dbError);
        }

        // 4. Очищаем таймаут и завершаем процесс
        if (shutdownTimeout) {
            clearTimeout(shutdownTimeout);
        }

        logger.info('🎉 Shutdown completed gracefully');
        
        // Даем время на запись логов
        setTimeout(() => {
            process.exit(0);
        }, 1000);

    } catch (error) {
        logger.error('💥 Error during shutdown', {
            error: error instanceof Error ? error.message : String(error),
            stack: error instanceof Error ? error.stack : undefined
        });
        
        // Очищаем таймаут перед выходом
        if (shutdownTimeout) {
            clearTimeout(shutdownTimeout);
        }
        
        process.exit(1);
    }
}

// Регистрируем обработчики сигналов
shutdownSignals.forEach(signal => {
    process.on(signal, () => {
        logger.info(`📡 Received ${signal} signal`);
        gracefulShutdown(signal).catch(() => process.exit(1));
    });
});

// Обработка необработанных исключений
process.on('uncaughtException', (error) => {
    logger.error('🚨 Uncaught Exception', {
        error: error.message,
        stack: error.stack,
        name: error.name
    });
    
    // Даем время на логирование, затем завершаем
    setTimeout(() => {
        gracefulShutdown('UNCAUGHT_EXCEPTION').catch(() => process.exit(1));
    }, 2000);
});

process.on('unhandledRejection', (reason, promise) => {
    logger.error('🚨 Unhandled Rejection', {
        reason: reason instanceof Error ? reason.message : String(reason),
        promise: promise
    });
    
    // Даем время на логирование, затем завершаем
    setTimeout(() => {
        gracefulShutdown('UNHANDLED_REJECTION').catch(() => process.exit(1));
    }, 2000);
});

// Обработка выхода из процесса
process.on('exit', (code) => {
    logger.info(`Process exiting with code: ${code}`);
});

// Увеличиваем лимит слушателей событий
process.setMaxListeners(20);

// Мониторинг использования памяти
function setupMemoryMonitoring() {
    setInterval(() => {
        const memoryUsage = process.memoryUsage();
        const memoryMB = {
            rss: Math.round(memoryUsage.rss / 1024 / 1024 * 100) / 100,
            heapTotal: Math.round(memoryUsage.heapTotal / 1024 / 1024 * 100) / 100,
            heapUsed: Math.round(memoryUsage.heapUsed / 1024 / 1024 * 100) / 100,
            external: Math.round(memoryUsage.external / 1024 / 1024 * 100) / 100
        };
        
        // Логируем только если использование превышает 100MB
        if (memoryMB.heapUsed > 100) {
            logger.info(`📊 Memory usage: ${JSON.stringify(memoryMB)}`);
        }
        
        // Предупреждение при высоком использовании
        if (memoryMB.heapUsed > 500) {
            logger.warn(`⚠️ High memory usage: ${memoryMB.heapUsed}MB`);
        }
    }, 30000); // Каждые 30 секунд
}

// Проверка переменных окружения
function validateEnvironment() {
    const requiredEnvVars = ['DISCORD_BOT_TOKEN', 'TELEGRAM_BOT_TOKEN', 'DATABASE_URL'];
    const missingEnvVars = requiredEnvVars.filter(env => !process.env[env]);
    
    if (missingEnvVars.length > 0) {
        throw new Error(`Missing required environment variables: ${missingEnvVars.join(', ')}`);
    }
    
    // Дополнительные проверки
    if (!process.env.DATABASE_URL) {
        throw new Error('Invalid DATABASE_URL format');
    }
}

const main = async () => {
    try {
        logger.info('🚀 Starting Media Sync Bot...');
        logger.info(`🌍 Environment: ${process.env.NODE_ENV || 'development'}`);
        logger.info(`👤 Process PID: ${process.pid}`);
        logger.info(`📅 Start time: ${new Date().toISOString()}`);

        // Проверяем переменные окружения
        validateEnvironment();

        // Подключаемся к базе данных
        logger.info('🔌 Connecting to database...');
        try {
            await prisma.$connect();
            logger.info('✅ Database connected successfully');
            
            // Проверяем подключение
            await prisma.$queryRaw`SELECT 1`;
            logger.info('✅ Database connection test passed');
        } catch (dbError) {
            logger.error('❌ Failed to connect to database:', dbError);
            throw new Error('Database connection failed');
        }

        // Запускаем мониторинг памяти
        setupMemoryMonitoring();

        // Запускаем Discord бота
        logger.info('🤖 Starting Discord bot...');
        try {
            await startDiscordBot();
            logger.info('✅ Discord bot started');
            
            // Проверяем состояние Discord бота
            if (discordClient.user) {
                logger.info(`🤖 Discord bot logged in as: ${discordClient.user.tag}`);
                logger.info(`🏠 Serving ${discordClient.guilds.cache.size} guilds`);
            }
        } catch (discordError) {
            logger.error('❌ Failed to start Discord bot:', discordError);
            throw new Error('Discord bot startup failed');
        }

        // Запускаем Telegram бота
        logger.info('🤖 Starting Telegram bot...');
        try {
            await startTelegramBot();
            logger.info('✅ Telegram bot started');
        } catch (telegramError) {
            logger.error('❌ Failed to start Telegram bot:', telegramError);
            throw new Error('Telegram bot startup failed');
        }

        logger.info('🎉 Bot started successfully!');
        logger.info('🛑 Press Ctrl+C to stop the bot');
        
        // Периодическая проверка состояния ботов
        setInterval(() => {
            const status = {
                discord: discordClient?.isReady() || false,
                discordUser: discordClient?.user?.tag || 'Not logged in',
                telegram: true, // Если бот запущен, значит он работает
                timestamp: new Date().toISOString(),
                uptime: process.uptime()
            };
            
            if (!status.discord && process.uptime() > 60) {
                logger.warn('⚠️ Discord bot is not ready after 60 seconds');
            }
        }, 60000); // Каждую минуту

    } catch (error) {
        logger.error('❌ Failed to start bot', {
            error: error instanceof Error ? error.message : String(error),
            stack: error instanceof Error ? error.stack : undefined
        });
        
        // Ждем 3 секунды перед завершением для логирования
        setTimeout(() => {
            gracefulShutdown('STARTUP_ERROR').catch(() => process.exit(1));
        }, 3000);
        
        // Не продолжаем выполнение
        return;
    }
}

// Обработка завершения при ошибках в асинхронных операциях
const handleMain = async () => {
    try {
        await main();
    } catch (error) {
        logger.error('Unexpected error in main execution:', error);
        setTimeout(() => {
            gracefulShutdown('MAIN_EXECUTION_ERROR').catch(() => process.exit(1));
        }, 1000);
    }
};

// Запускаем приложение
handleMain();

export { gracefulShutdown };
