import dotenv from "dotenv";
import path from "path";
import { z } from "zod";

// Загружаем .env файл
dotenv.config();

// Схема валидации с дефолтными значениями и преобразованиями
const envSchema = z.object({
    // ============= ОБЯЗАТЕЛЬНЫЕ ПЕРЕМЕННЫЕ =============
    telegramBotToken: z.string({
        error: "TELEGRAM_BOT_TOKEN is required for Telegram bot",
    }).min(1, "TELEGRAM_BOT_TOKEN cannot be empty"),
    
    discordBotToken: z.string({
        error: "DISCORD_BOT_TOKEN is required for Discord bot",
    }).min(1, "DISCORD_BOT_TOKEN cannot be empty"),

    tenorApiKey: z.string()
        .default("LIVDSRZULELA"),
    
    // ============= БАЗА ДАННЫХ =============
    databaseUrl: z.string()
        .default("file:./database.db")
        .refine(
            (url) => url.startsWith("file:") || url.startsWith("sqlite:"),
            {
                message: "DATABASE_URL must start with 'file:' or 'sqlite:' for SQLite database",
            }
        ),
    
    // ============= ХРАНИЛИЩЕ =============
    storageBaseDir: z.string()
        .default(path.resolve(process.cwd(), "data", "gifs"))
        .transform((dir) => path.resolve(dir)), // Всегда абсолютный путь
    
    maxFileSizeMB: z.coerce
        .number()
        .int()
        .positive()
        .max(100, "MAX_FILE_SIZE_MB cannot exceed 100MB")
        .default(50),
    
    // ============= ЛОГИРОВАНИЕ =============
    logLevel: z.enum(['error', 'warn', 'info', 'debug', 'verbose'])
        .default('info'),
    
    logToFile: z.enum(['true', 'false'])
        .default('true')
        .transform((val) => val === 'true'),
    
    logDir: z.string()
        .default(path.resolve(process.cwd(), "logs"))
        .transform((dir) => path.resolve(dir)),
    
    // ============= БОТЫ И АДМИНИСТРИРОВАНИЕ =============
    nodeEnv: z.enum(['development', 'production', 'test'])
        .default('development'),
    
    telegramAdminIds: z.string()
        .optional()
        .default('')
        .transform((ids) => 
            ids.split(',')
                .map(id => id.trim())
                .filter(id => id.length > 0)
        ),
    
    discordAdminIds: z.string()
        .optional()
        .default('')
        .transform((ids) => 
            ids.split(',')
                .map(id => id.trim())
                .filter(id => id.length > 0)
        ),
    
    // ============= НАСТРОЙКИ СИНХРОНИЗАЦИИ =============
    syncDirection: z.enum(['both', 'telegram_to_discord', 'discord_to_telegram'])
        .default('both'),
    
    autoConvertVideos: z.enum(['true', 'false'])
        .default('true')
        .transform((val) => val === 'true'),
    
    videoMaxDuration: z.coerce
        .number()
        .int()
        .positive()
        .max(60, "VIDEO_MAX_DURATION cannot exceed 60 seconds")
        .default(10),
    
    // ============= НАСТРОЙКИ БЕЗОПАСНОСТИ =============
    rateLimitPerUser: z.coerce
        .number()
        .int()
        .positive()
        .default(10),
    
    rateLimitWindowMs: z.coerce
        .number()
        .int()
        .positive()
        .default(60000), // 1 минута
    
    // ============= РЕЗЕРВНОЕ КОПИРОВАНИЕ =============
    backupEnabled: z.enum(['true', 'false'])
        .default('false')
        .transform((val) => val === 'true'),
    
    backupIntervalHours: z.coerce
        .number()
        .int()
        .positive()
        .default(24),
    
    backupDir: z.string()
        .default(path.resolve(process.cwd(), "backups"))
        .transform((dir) => path.resolve(dir)),
    
    // ============= ДОПОЛНИТЕЛЬНЫЕ НАСТРОЙКИ =============
    port: z.coerce
        .number()
        .int()
        .min(1)
        .max(65535)
        .optional()
        .default(3000),
    
    host: z.string()
        .default('localhost'),
    
    // ============= ДЕБАГ-РЕЖИМ =============
    debugMode: z.enum(['true', 'false'])
        .default('false')
        .transform((val) => val === 'true'),
    
    debugLogAllEvents: z.enum(['true', 'false'])
        .default('false')
        .transform((val) => val === 'true'),
});

// Тип для TypeScript
export type EnvConfig = z.infer<typeof envSchema>;

// Парсинг и валидация
function parseAndValidateEnv(): EnvConfig {
    try {
        const rawEnv = {
            telegramBotToken: process.env.TELEGRAM_BOT_TOKEN,
            discordBotToken: process.env.DISCORD_BOT_TOKEN,
            databaseUrl: process.env.DATABASE_URL,
            storageBaseDir: process.env.STORAGE_BASE_DIR,
            maxFileSizeMB: process.env.MAX_FILE_SIZE_MB,
            logLevel: process.env.LOG_LEVEL,
            logToFile: process.env.LOG_TO_FILE,
            logDir: process.env.LOG_DIR,
            nodeEnv: process.env.NODE_ENV,
            telegramAdminIds: process.env.TELEGRAM_ADMIN_IDS,
            discordAdminIds: process.env.DISCORD_ADMIN_IDS,
            syncDirection: process.env.SYNC_DIRECTION,
            autoConvertVideos: process.env.AUTO_CONVERT_VIDEOS,
            videoMaxDuration: process.env.VIDEO_MAX_DURATION,
            rateLimitPerUser: process.env.RATE_LIMIT_PER_USER,
            rateLimitWindowMs: process.env.RATE_LIMIT_WINDOW_MS,
            backupEnabled: process.env.BACKUP_ENABLED,
            backupIntervalHours: process.env.BACKUP_INTERVAL_HOURS,
            backupDir: process.env.BACKUP_DIR,
            port: process.env.PORT,
            host: process.env.HOST,
            debugMode: process.env.DEBUG_MODE,
            debugLogAllEvents: process.env.DEBUG_LOG_ALL_EVENTS,
        };

        const result = envSchema.safeParse(rawEnv);
        
        if (!result.success) {
            let currentError: Error = result.error;
            const errorsList = [currentError];
            while (currentError.cause) {
                currentError = currentError.cause as Error;
                errorsList.push(currentError);
            }

            const errors = errorsList.map((err: any) => `• ${err.path.join('.')}: ${err.message}`)
                .join('\n');
            
            console.error('❌ Environment variables validation failed:\n', errors);
            console.error('\n📋 Required .env file structure:');
            console.error(`
# ============= ОБЯЗАТЕЛЬНЫЕ =============
TELEGRAM_BOT_TOKEN=your_telegram_bot_token
DISCORD_BOT_TOKEN=your_discord_bot_token

# ============= БАЗА ДАННЫХ =============
DATABASE_URL=file:./database.db

# ============= ХРАНИЛИЩЕ =============
MAX_FILE_SIZE_MB=50

# ============= ЛОГИРОВАНИЕ =============
LOG_LEVEL=info
LOG_TO_FILE=true
LOG_DIR=./logs

# ============= АДМИНИСТРИРОВАНИЕ =============
NODE_ENV=development
TELEGRAM_ADMIN_IDS=123456789,987654321
DISCORD_ADMIN_IDS=123456789012345678

# ============= НАСТРОЙКИ СИНХРОНИЗАЦИИ =============
SYNC_DIRECTION=both
AUTO_CONVERT_VIDEOS=true
VIDEO_MAX_DURATION=10

# ============= БЕЗОПАСНОСТЬ =============
RATE_LIMIT_PER_USER=10
RATE_LIMIT_WINDOW_MS=60000

# ============= РЕЗЕРВНОЕ КОПИРОВАНИЕ =============
BACKUP_ENABLED=false
BACKUP_INTERVAL_HOURS=24
BACKUP_DIR=./backups

# ============= ДОПОЛНИТЕЛЬНОЕ =============
PORT=3000
HOST=localhost

# ============= ДЕБАГ =============
DEBUG_MODE=false
DEBUG_LOG_ALL_EVENTS=false
            `.trim());
            
            process.exit(1);
        }
        
        return result.data;
    } catch (error) {
        console.error('❌ Failed to parse environment variables:', error);
        process.exit(1);
    }
}

// Основной объект конфигурации
export const env: EnvConfig & {
    // Вычисляемые свойства
    maxFileSizeBytes: number;
    isDevelopment: boolean;
    isProduction: boolean;
    isTest: boolean;
    
    // Методы
    validate(): void;
    logConfig(): void;
    getBotConfig(botType: 'telegram' | 'discord'): { token: string; adminIds: string[] };
} = (() => {
    const config = parseAndValidateEnv();
    
    return {
        ...config,
        
        // Вычисляемые свойства
        get maxFileSizeBytes(): number {
            return this.maxFileSizeMB * 1024 * 1024;
        },
        
        get isDevelopment(): boolean {
            return this.nodeEnv === 'development';
        },
        
        get isProduction(): boolean {
            return this.nodeEnv === 'production';
        },
        
        get isTest(): boolean {
            return this.nodeEnv === 'test';
        },
        
        // Методы
        validate(): void {
            // Проверка токенов
            if (!this.telegramBotToken && !this.discordBotToken) {
                throw new Error("At least one bot token must be provided");
            }
            
            // Проверка директорий
            const dirsToCheck = [
                { path: this.storageBaseDir, name: 'STORAGE_BASE_DIR' },
                { path: this.logDir, name: 'LOG_DIR' },
                ...(this.backupEnabled ? [{ path: this.backupDir, name: 'BACKUP_DIR' }] : []),
            ];
            
            for (const dir of dirsToCheck) {
                try {
                    require('fs').accessSync(dir.path, require('fs').constants.R_OK);
                } catch {
                    console.warn(`⚠️ Directory ${dir.name} (${dir.path}) is not accessible or doesn't exist`);
                }
            }
            
            // Предупреждения для разработки
            if (this.isDevelopment) {
                console.warn('⚠️ Running in DEVELOPMENT mode');
                if (this.debugMode) {
                    console.warn('⚠️ DEBUG_MODE is enabled - this may impact performance');
                }
            }
            
            if (this.isProduction && this.debugMode) {
                console.warn('⚠️ WARNING: DEBUG_MODE is enabled in PRODUCTION!');
            }
        },
        
        logConfig(): void {
            const maskedToken = (token: string) => 
                token ? `${token.substring(0, 4)}...${token.substring(token.length - 4)}` : 'not set';
            
            console.log('📋 Environment Configuration:');
            console.log(`• Environment: ${this.nodeEnv}`);
            console.log(`• Telegram Bot Token: ${maskedToken(this.telegramBotToken)}`);
            console.log(`• Discord Bot Token: ${maskedToken(this.discordBotToken)}`);
            console.log(`• Database: ${this.databaseUrl}`);
            console.log(`• Storage Directory: ${this.storageBaseDir}`);
            console.log(`• Max File Size: ${this.maxFileSizeMB}MB (${this.maxFileSizeBytes} bytes)`);
            console.log(`• Log Level: ${this.logLevel}`);
            console.log(`• Log to File: ${this.logToFile}`);
            console.log(`• Sync Direction: ${this.syncDirection}`);
            console.log(`• Auto Convert Videos: ${this.autoConvertVideos}`);
            console.log(`• Video Max Duration: ${this.videoMaxDuration}s`);
            console.log(`• Telegram Admins: ${this.telegramAdminIds.length}`);
            console.log(`• Discord Admins: ${this.discordAdminIds.length}`);
            console.log(`• Rate Limit: ${this.rateLimitPerUser}/min per user`);
            console.log(`• Backup Enabled: ${this.backupEnabled}`);
            
            if (this.debugMode) {
                console.log('• Debug Mode: ENABLED');
            }
        },
        
        getBotConfig(botType: 'telegram' | 'discord'): { token: string; adminIds: string[] } {
            if (botType === 'telegram') {
                return {
                    token: this.telegramBotToken,
                    adminIds: this.telegramAdminIds,
                };
            } else {
                return {
                    token: this.discordBotToken,
                    adminIds: this.discordAdminIds,
                };
            }
        },
    };
})();

// Утилиты для использования
export const config = {
    // Боты
    telegram: {
        token: env.telegramBotToken,
        adminIds: env.telegramAdminIds,
    },
    
    discord: {
        token: env.discordBotToken,
        adminIds: env.discordAdminIds,
    },
    
    // База данных
    database: {
        url: env.databaseUrl,
    },
    
    // Хранилище
    storage: {
        baseDir: env.storageBaseDir,
        maxFileSizeMB: env.maxFileSizeMB,
        maxFileSizeBytes: env.maxFileSizeBytes,
    },
    
    // Логирование
    logging: {
        level: env.logLevel,
        toFile: env.logToFile,
        dir: env.logDir,
    },
    
    // Синхронизация
    sync: {
        direction: env.syncDirection,
        autoConvertVideos: env.autoConvertVideos,
        videoMaxDuration: env.videoMaxDuration,
    },
    
    // Безопасность
    security: {
        rateLimit: {
            perUser: env.rateLimitPerUser,
            windowMs: env.rateLimitWindowMs,
        },
    },
    
    // Резервное копирование
    backup: {
        enabled: env.backupEnabled,
        intervalHours: env.backupIntervalHours,
        dir: env.backupDir,
    },
    
    // Приложение
    app: {
        env: env.nodeEnv,
        port: env.port,
        host: env.host,
        isDevelopment: env.isDevelopment,
        isProduction: env.isProduction,
        isTest: env.isTest,
    },
    
    // Отладка
    debug: {
        enabled: env.debugMode,
        logAllEvents: env.debugLogAllEvents,
    },
};

// Сохраняем обратную совместимость с старым кодом
export const oldEnvCompat = {
    databaseUrl: env.databaseUrl,
    telegramBotToken: env.telegramBotToken,
    discordBotToken: env.discordBotToken,
    storageBaseDir: env.storageBaseDir,
    maxFileSizeMB: env.maxFileSizeMB,
    logLevel: env.logLevel,
    maxFileSizeBytes: env.maxFileSizeBytes,
    
    // Старый метод валидации
    validate() {
        env.validate();
    },
};

// Автоматическая валидация при импорте (опционально)
if (process.env.NODE_ENV !== 'test') {
    try {
        env.validate();
        if (env.isDevelopment) {
            env.logConfig();
        }
    } catch (error) {
        console.error('❌ Configuration validation failed:', error);
        process.exit(1);
    }
}

// Экспортируем по умолчанию для удобства
export default env;
