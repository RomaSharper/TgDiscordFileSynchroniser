import { logger } from './logger';
import { existsSync, mkdirSync, writeFileSync, readFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { spawn } from 'child_process';
import { VideoAnalyzer } from './video-analyzer';

export interface MediaInfo {
    type: 'animation' | 'video' | 'document' | 'photo' | 'audio' | 'voice';
    mimeType: string;
    fileName?: string;
    fileSize: number;
    duration?: number;
    width?: number;
    height?: number;
    hasAudio?: boolean;
    isGif?: boolean;
}

export interface ProcessedMedia {
    buffer: Buffer;
    fileName: string;
    mimeType: string;
    isGif: boolean;
    wasConverted: boolean;
    originalType: string;
    hasAudio?: boolean;
    optimizationLevel?: 'low' | 'medium' | 'high' | 'extreme';
}

export interface VideoAnalysis {
    duration: number;
    width: number;
    height: number;
    fps: number;
    hasAudio: boolean;
    isGif: boolean;
}

// Определяем типы для профилей сжатия
interface DiscordCompressionProfile {
    fps: number;
    width: number;
    height: number;
    colors: number;
    dither: string;
    maxSizeBytes: number;
    crf: number;
    videoBitrate: string;
    audioBitrate: string;
    paletteMethod: string;
    optimize: string;
}

interface TelegramCompressionProfile {
    fps: number;
    width: number;
    colors: number;
    dither: string;
    maxSizeBytes: number;
}

export class MediaProcessor {
    // Discord limits: 8MB for free tier, 50MB for nitro
    private static readonly DISCORD_MAX_SIZE_BYTES = 7.5 * 1024 * 1024; // 7.5MB с запасом
    private static readonly DISCORD_NITRO_SIZE_BYTES = 25 * 1024 * 1024; // 25MB для Nitro
    private static readonly TELEGRAM_MAX_SIZE_BYTES = 50 * 1024 * 1024; // 50MB для Telegram
    private static readonly CONVERSION_TIMEOUT = 45000; // 45 секунд
    private static readonly MAX_GIF_DURATION = 15; // Максимальная длительность для GIF (уменьшено)
    private static readonly MIN_GIF_FPS = 5; // Минимальный FPS
    private static readonly OPTIMAL_GIF_FPS = 10; // Оптимальный FPS для Discord

    // НОВЫЕ: Конфигурации для агрессивного сжатия Discord
    private static readonly DISCORD_COMPRESSION_PROFILES: Record<string, DiscordCompressionProfile> = {
        EXTREME: {  // Максимальное сжатие (только если ничего не помогает)
            fps: 5,
            width: 240,
            height: 240,
            colors: 32,
            dither: 'bayer:bayer_scale=3',
            maxSizeBytes: 7.5 * 1024 * 1024,
            crf: 36,
            videoBitrate: '400k',
            audioBitrate: '48k',
            paletteMethod: 'single', // Использует одну палитру для всего GIF
            optimize: '3', // Агрессивная оптимизация
        },
        HIGH: {  // Высокое сжатие (рекомендуется для больших файлов)
            fps: 8,
            width: 320,
            height: 320,
            colors: 64,
            dither: 'bayer:bayer_scale=2',
            maxSizeBytes: 7.5 * 1024 * 1024,
            crf: 32,
            videoBitrate: '600k',
            audioBitrate: '64k',
            paletteMethod: 'diff', // Диффузия для лучшего качества
            optimize: '2',
        },
        MEDIUM: {  // Баланс качества и размера (по умолчанию)
            fps: 10,
            width: 400,
            height: 400,
            colors: 96,
            dither: 'floyd_steinberg',
            maxSizeBytes: 7.5 * 1024 * 1024,
            crf: 28,
            videoBitrate: '800k',
            audioBitrate: '96k',
            paletteMethod: 'full', // Полная палитра
            optimize: '1',
        },
        LOW: {  // Минимальное сжатие (для маленьких файлов)
            fps: 12,
            width: 480,
            height: 480,
            colors: 128,
            dither: 'sierra2_4a',
            maxSizeBytes: 7.5 * 1024 * 1024,
            crf: 24,
            videoBitrate: '1000k',
            audioBitrate: '128k',
            paletteMethod: 'full',
            optimize: '0',
        }
    };

    // Конфигурации для Telegram (менее агрессивные)
    private static readonly TELEGRAM_COMPRESSION_PROFILES: Record<string, TelegramCompressionProfile> = {
        HIGH: {
            fps: 15,
            width: 640,
            colors: 128,
            dither: 'sierra2_4a',
            maxSizeBytes: 45 * 1024 * 1024,
        },
        MEDIUM: {
            fps: 20,
            width: 720,
            colors: 192,
            dither: 'sierra2_4a',
            maxSizeBytes: 35 * 1024 * 1024,
        }
    };

    /**
     * Определяет тип медиа и обрабатывает его с агрессивным сжатием для Discord
     */
    static async processTelegramMedia(
        buffer: Buffer,
        mediaInfo: MediaInfo,
        options: {
            convertToGif?: boolean;
            maxFileSizeMB?: number;
            keepOriginal?: boolean;
            detectAudio?: boolean;
            detectGif?: boolean;
            autoConvertVideosWithoutAudio?: boolean;
            qualityProfile?: 'EXTREME' | 'HIGH' | 'MEDIUM' | 'LOW' | 'AUTO';
            targetPlatform?: 'DISCORD' | 'TELEGRAM' | 'LOCAL';
            useNitro?: boolean; // Флаг Nitro пользователя
        } = {}
    ): Promise<ProcessedMedia> {
        const {
            convertToGif = true,
            maxFileSizeMB = 50,
            keepOriginal = false,
            detectAudio = true,
            detectGif = true,
            autoConvertVideosWithoutAudio = true,
            qualityProfile = 'AUTO',
            targetPlatform = 'DISCORD', // По умолчанию для Discord
            useNitro = false // Предполагаем, что у большинства нет Nitro
        } = options;

        const timestamp = Date.now();
        const fileSizeMB = buffer.length / 1024 / 1024;
        let optimizationLevel: 'low' | 'medium' | 'high' | 'extreme' = 'medium';

        logger.info(`[${targetPlatform}] Processing: ${mediaInfo.type}, ${fileSizeMB.toFixed(2)}MB, ${mediaInfo.mimeType}`);

        // Определяем максимальный размер на основе платформы и Nitro
        const maxSizeBytes = targetPlatform === 'DISCORD'
            ? (useNitro ? this.DISCORD_NITRO_SIZE_BYTES : this.DISCORD_MAX_SIZE_BYTES)
            : this.TELEGRAM_MAX_SIZE_BYTES;

        // Если файл больше максимума, сразу применяем агрессивное сжатие
        const needsAggressiveCompression = buffer.length > maxSizeBytes;

        let processedBuffer = buffer;
        let finalMimeType = mediaInfo.mimeType;
        let isGif = false;
        let wasConverted = false;
        let originalFileName = mediaInfo.fileName || `media_${timestamp}`;
        let hasAudio = mediaInfo.hasAudio;
        let isDefinitelyGif = mediaInfo.isGif || false;
        let videoAnalysis: VideoAnalysis | null = null;

        // Убираем расширение из имени файла
        const baseName = originalFileName.replace(/\.[^/.]+$/, "");

        // Определяем тип контента и обрабатываем
        switch (mediaInfo.type) {
            case 'animation': // Telegram отправляет GIF как MP4
            case 'video':
                try {
                    // Анализируем видео
                    videoAnalysis = await this.analyzeVideo(buffer, originalFileName);
                    hasAudio = videoAnalysis.hasAudio;
                    isDefinitelyGif = videoAnalysis.isGif;

                    logger.info(`Video analysis: ${videoAnalysis.width}x${videoAnalysis.height}, ` +
                        `fps=${videoAnalysis.fps}, duration=${videoAnalysis.duration}s, ` +
                        `hasAudio=${hasAudio}, isGif=${isDefinitelyGif}`);

                    // ВАЖНО: Для Discord все видео без звука конвертируем в GIF
                    if (targetPlatform === 'DISCORD' && !hasAudio) {
                        isDefinitelyGif = true;
                        logger.info('Video has no audio, forcing GIF conversion for Discord');
                    }

                    // Определяем профиль сжатия
                    const profile = this.determineCompressionProfile(
                        videoAnalysis,
                        buffer.length,
                        targetPlatform,
                        qualityProfile,
                        needsAggressiveCompression
                    );

                    // Определяем уровень оптимизации
                    optimizationLevel = this.getOptimizationLevel(profile);

                    // Для Discord: видео без звука = GIF, видео со звуком = сжатое видео
                    if (targetPlatform === 'DISCORD' && (!hasAudio || isDefinitelyGif)) {
                        let discordProfile = profile as DiscordCompressionProfile;
                        // Конвертируем в GIF с агрессивным сжатием
                        logger.info(`Converting to GIF with ${discordProfile.fps}fps, ${discordProfile.width}x${discordProfile.height}`);

                        try {
                            processedBuffer = await this.convertToDiscordGif(
                                buffer,
                                discordProfile,
                                needsAggressiveCompression
                            );

                            finalMimeType = 'image/gif';
                            wasConverted = true;
                            isGif = true;

                            // Проверяем и дополнительно сжимаем если нужно
                            if (processedBuffer.length > profile.maxSizeBytes) {
                                logger.warn('First compression not enough, applying additional compression...');
                                processedBuffer = await this.applyExtremeCompression(
                                    processedBuffer,
                                    'gif',
                                    targetPlatform
                                );
                            }
                        } catch (gifError) {
                            logger.error('GIF conversion failed, trying video compression:', gifError);
                            // Пробуем сжать как видео
                            processedBuffer = await this.compressVideoForDiscord(
                                buffer,
                                videoAnalysis,
                                profile as DiscordCompressionProfile
                            );
                            wasConverted = true;
                            isGif = false;
                        }
                    } else {
                        let discordProfile = profile as DiscordCompressionProfile;
                        // Сжимаем видео
                        logger.info(`Compressing video with CRF ${discordProfile.crf}, ${discordProfile.videoBitrate}`);
                        processedBuffer = await this.compressVideoForDiscord(
                            buffer,
                            videoAnalysis,
                            discordProfile
                        );
                        wasConverted = true;
                        isGif = false;
                    }
                } catch (error) {
                    logger.error(`Error processing ${mediaInfo.type}:`, error);

                    // Аварийное сжатие
                    if (buffer.length > maxSizeBytes) {
                        logger.warn('Emergency compression triggered');
                        processedBuffer = await this.emergencyCompress(
                            buffer,
                            mediaInfo.type,
                            targetPlatform
                        );
                        wasConverted = true;
                    }
                }
                break;

            case 'document':
                // Проверяем, является ли документ GIF
                if (detectGif && (mediaInfo.mimeType === 'image/gif' ||
                    originalFileName.toLowerCase().endsWith('.gif'))) {

                    isGif = true;
                    finalMimeType = 'image/gif';

                    // Для Discord агрессивно сжимаем GIF
                    if (targetPlatform === 'DISCORD' && buffer.length > maxSizeBytes) {
                        logger.info('Compressing GIF for Discord...');
                        processedBuffer = await this.aggressivelyCompressGifForDiscord(buffer);
                        wasConverted = true;
                    }
                }
                break;

            case 'photo':
                // Для фото просто сжимаем JPEG
                if (targetPlatform === 'DISCORD' && buffer.length > maxSizeBytes) {
                    processedBuffer = await this.compressImageForDiscord(buffer);
                    wasConverted = true;
                }
                break;

            default:
                // Для других типов просто проверяем размер
                if (buffer.length > maxSizeBytes) {
                    throw new Error(`Файл слишком большой (${fileSizeMB.toFixed(2)}MB). Максимум: ${maxSizeBytes / 1024 / 1024}MB`);
                }
        }

        // Финальная проверка размера для Discord
        if (targetPlatform === 'DISCORD' && processedBuffer.length > maxSizeBytes) {
            const finalSizeMB = processedBuffer.length / 1024 / 1024;
            const maxAllowedMB = maxSizeBytes / 1024 / 1024;

            logger.error(`File still too large after compression: ${finalSizeMB.toFixed(2)}MB > ${maxAllowedMB}MB`);

            // Последняя попытка: экстремальное сжатие
            if (isGif) {
                processedBuffer = await this.ultraCompressGifForDiscord(processedBuffer);
                optimizationLevel = 'extreme';
            }

            // Если все еще слишком большой
            if (processedBuffer.length > maxSizeBytes) {
                throw new Error(`Не удалось уменьшить файл. Итоговый размер: ${finalSizeMB.toFixed(2)}MB, лимит: ${maxAllowedMB}MB`);
            }
        }

        // Определяем расширение файла
        let extension = this.getFileExtension(finalMimeType, mediaInfo.type, hasAudio, isGif);

        // Создаем имя файла с указанием сжатия
        const compressionSuffix = wasConverted ? `_compressed_${optimizationLevel}` : '';
        const fileName = `${baseName}${compressionSuffix}_${timestamp}${extension}`;

        return {
            buffer: processedBuffer,
            fileName,
            mimeType: finalMimeType,
            isGif,
            wasConverted,
            originalType: mediaInfo.type,
            hasAudio,
            optimizationLevel
        };
    }

    /**
     * Конвертирует в GIF с оптимизацией для Discord
     */
    /**
 * Конвертирует в GIF с оптимизацией для Discord (упрощенная версия)
 */
    private static async convertToDiscordGif(
        inputBuffer: Buffer,
        profile: DiscordCompressionProfile,
        isLargeFile: boolean
    ): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            const tempDir = join(process.cwd(), 'temp');
            if (!existsSync(tempDir)) {
                mkdirSync(tempDir, { recursive: true });
            }

            const timestamp = Date.now();
            const inputPath = join(tempDir, `discord_gif_in_${timestamp}.mp4`);
            const outputPath = join(tempDir, `discord_gif_out_${timestamp}.gif`);

            try {
                writeFileSync(inputPath, inputBuffer);

                // УПРОЩЕННЫЕ ПАРАМЕТРЫ - меньше шансов на ошибку
                const ffmpegArgs = [
                    '-i', inputPath,

                    // Простое преобразование без сложных фильтров
                    '-vf', `fps=${Math.min(profile.fps, 10)},scale=${Math.min(profile.width, 320)}:-2`,

                    // Упрощенная палитра
                    '-loop', '0',
                    '-gifflags', '+transdiff',
                    '-y',
                    outputPath
                ];

                logger.info(`Simple GIF conversion: ${profile.fps}fps, ${profile.width}px`);

                const ffmpeg = spawn('ffmpeg', ffmpegArgs, {
                    stdio: ['pipe', 'pipe', 'pipe']
                });

                let stderr = '';
                ffmpeg.stderr.on('data', (data) => {
                    stderr += data.toString();
                });

                ffmpeg.on('close', (code) => {
                    try {
                        if (code === 0 && existsSync(outputPath)) {
                            const gifBuffer = readFileSync(outputPath);
                            const gifSizeMB = gifBuffer.length / 1024 / 1024;
                            logger.info(`Simple GIF conversion successful: ${gifSizeMB.toFixed(2)}MB`);

                            // Очистка
                            unlinkSync(inputPath);
                            unlinkSync(outputPath);
                            resolve(gifBuffer);
                        } else {
                            logger.warn(`Simple conversion failed, code: ${code}`);
                            logger.info(`FFmpeg stderr: ${stderr.substring(0, 200)}`);

                            // Пробуем максимально простую конвертацию
                            this.tryUltraSimpleConversion(inputBuffer, inputPath, outputPath)
                                .then(resolve)
                                .catch(() => reject(new Error('Все попытки конвертации провалились')));
                        }
                    } catch (error) {
                        logger.error('Error in simple conversion cleanup:', error);
                        reject(error);
                    } finally {
                        // Очистка в любом случае
                        try {
                            if (existsSync(inputPath)) unlinkSync(inputPath);
                            if (existsSync(outputPath)) unlinkSync(outputPath);
                        } catch { }
                    }
                });

                ffmpeg.on('error', (error) => {
                    logger.error('FFmpeg error in simple conversion:', error);
                    try {
                        if (existsSync(inputPath)) unlinkSync(inputPath);
                        if (existsSync(outputPath)) unlinkSync(outputPath);
                    } catch { }

                    // Пробуем максимально простую конвертацию
                    this.tryUltraSimpleConversion(inputBuffer, inputPath, outputPath)
                        .then(resolve)
                        .catch(() => reject(error));
                });

                // Таймаут
                setTimeout(() => {
                    try { ffmpeg.kill('SIGKILL'); } catch { }
                    try {
                        if (existsSync(inputPath)) unlinkSync(inputPath);
                        if (existsSync(outputPath)) unlinkSync(outputPath);
                    } catch { }

                    logger.warn('GIF conversion timeout, trying ultra simple...');
                    this.tryUltraSimpleConversion(inputBuffer, inputPath, outputPath)
                        .then(resolve)
                        .catch(() => reject(new Error('Conversion timeout')));
                }, 30000);

            } catch (error) {
                logger.error('Error starting simple conversion:', error);
                reject(error);
            }
        });
    }

    /**
     * Максимально простая конвертация (последнее средство)
     */
    private static async tryUltraSimpleConversion(
        originalBuffer: Buffer,
        inputPath: string,
        outputPath: string
    ): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            try {
                // Перезаписываем файл
                writeFileSync(inputPath, originalBuffer);

                // САМЫЕ ПРОСТЫЕ ПАРАМЕТРЫ
                const ffmpegArgs = [
                    '-i', inputPath,
                    '-vf', 'fps=8,scale=240:-2', // Фиксированные параметры
                    '-loop', '0',
                    '-y',
                    outputPath
                ];

                logger.info('Trying ultra simple conversion...');

                const ffmpeg = spawn('ffmpeg', ffmpegArgs);

                ffmpeg.on('close', (code) => {
                    try {
                        if (code === 0 && existsSync(outputPath)) {
                            const gifBuffer = readFileSync(outputPath);
                            const gifSizeMB = gifBuffer.length / 1024 / 1024;
                            logger.info(`Ultra simple conversion successful: ${gifSizeMB.toFixed(2)}MB`);
                            resolve(gifBuffer);
                        } else {
                            logger.error('Ultra simple conversion failed');
                            reject(new Error('Не удалось конвертировать в GIF'));
                        }
                    } catch (error) {
                        reject(error);
                    } finally {
                        try {
                            if (existsSync(inputPath)) unlinkSync(inputPath);
                            if (existsSync(outputPath)) unlinkSync(outputPath);
                        } catch { }
                    }
                });

                ffmpeg.on('error', (error) => {
                    logger.error('Ultra simple FFmpeg error:', error);
                    try {
                        if (existsSync(inputPath)) unlinkSync(inputPath);
                        if (existsSync(outputPath)) unlinkSync(outputPath);
                    } catch { }
                    reject(error);
                });

                setTimeout(() => {
                    try { ffmpeg.kill('SIGKILL'); } catch { }
                    try {
                        if (existsSync(inputPath)) unlinkSync(inputPath);
                        if (existsSync(outputPath)) unlinkSync(outputPath);
                    } catch { }
                    reject(new Error('Ultra simple conversion timeout'));
                }, 15000);

            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * Сжимает видео для Discord
     */
    private static async compressVideoForDiscord(
        inputBuffer: Buffer,
        analysis: VideoAnalysis,
        profile: DiscordCompressionProfile
    ): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            const tempDir = join(process.cwd(), 'temp');
            if (!existsSync(tempDir)) {
                mkdirSync(tempDir, { recursive: true });
            }

            const timestamp = Date.now();
            const inputPath = join(tempDir, `video_discord_in_${timestamp}.mp4`);
            const outputPath = join(tempDir, `video_discord_out_${timestamp}.mp4`);

            try {
                writeFileSync(inputPath, inputBuffer);

                // Агрессивные параметры сжатия видео для Discord
                const ffmpegArgs = [
                    '-i', inputPath,
                    '-c:v', 'libx264',
                    '-crf', profile.crf.toString(),
                    '-preset', 'veryfast', // Быстрее, но больше размер
                    '-maxrate', profile.videoBitrate,
                    '-bufsize', '2M',
                    '-vf', `scale=${profile.width}:${profile.height}:force_original_aspect_ratio=decrease`,
                    '-c:a', 'aac',
                    '-b:a', profile.audioBitrate,
                    '-ar', '44100',
                    '-ac', '2',
                    '-movflags', '+faststart',
                    '-y',
                    outputPath
                ];

                logger.info(`Compressing video: CRF ${profile.crf}, ${profile.videoBitrate}`);

                const ffmpeg = spawn('ffmpeg', ffmpegArgs);

                ffmpeg.on('close', (code) => {
                    try {
                        if (code === 0 && existsSync(outputPath)) {
                            const compressedBuffer = readFileSync(outputPath);
                            const originalMB = inputBuffer.length / 1024 / 1024;
                            const compressedMB = compressedBuffer.length / 1024 / 1024;

                            logger.info(`Video compressed: ${originalMB.toFixed(2)}MB → ${compressedMB.toFixed(2)}MB (${((originalMB - compressedMB) / originalMB * 100).toFixed(1)}% reduction)`);

                            unlinkSync(inputPath);
                            unlinkSync(outputPath);
                            resolve(compressedBuffer);
                        } else {
                            reject(new Error(`Video compression failed with code ${code}`));
                        }
                    } catch (error) {
                        reject(error);
                    } finally {
                        try {
                            if (existsSync(inputPath)) unlinkSync(inputPath);
                            if (existsSync(outputPath)) unlinkSync(outputPath);
                        } catch { }
                    }
                });

                ffmpeg.on('error', (error) => {
                    try {
                        if (existsSync(inputPath)) unlinkSync(inputPath);
                        if (existsSync(outputPath)) unlinkSync(outputPath);
                    } catch { }
                    reject(error);
                });

                setTimeout(() => {
                    try { ffmpeg.kill('SIGKILL'); } catch { }
                    reject(new Error('Video compression timeout'));
                }, 30000);

            } catch (error) {
                reject(error);
            }
        });
    }

    /**
     * Агрессивное сжатие GIF для Discord
     */
    private static async aggressivelyCompressGifForDiscord(inputBuffer: Buffer): Promise<Buffer> {
        return new Promise((resolve) => {
            const tempDir = join(process.cwd(), 'temp');
            if (!existsSync(tempDir)) {
                mkdirSync(tempDir, { recursive: true });
            }

            const timestamp = Date.now();
            const inputPath = join(tempDir, `gif_aggro_in_${timestamp}.gif`);
            const outputPath = join(tempDir, `gif_aggro_out_${timestamp}.gif`);

            try {
                writeFileSync(inputPath, inputBuffer);

                // Используем gifsicle для оптимального сжатия GIF
                const gifsicleArgs = [
                    '-O3', // Максимальная оптимизация
                    '--colors', '64',
                    '--lossy=100', // Агрессивное сжатие с потерями
                    '-o', outputPath,
                    inputPath
                ];

                const gifsicle = spawn('gifsicle', gifsicleArgs);

                gifsicle.on('close', (code) => {
                    try {
                        if (code === 0 && existsSync(outputPath)) {
                            const compressedBuffer = readFileSync(outputPath);
                            const originalMB = inputBuffer.length / 1024 / 1024;
                            const compressedMB = compressedBuffer.length / 1024 / 1024;

                            logger.info(`GIF compressed aggressively: ${originalMB.toFixed(2)}MB → ${compressedMB.toFixed(2)}MB`);

                            unlinkSync(inputPath);
                            unlinkSync(outputPath);
                            resolve(compressedBuffer);
                        } else {
                            // Если gifsicle не сработал, используем FFmpeg
                            this.compressGifWithFfmpeg(inputBuffer, inputPath, outputPath)
                                .then(resolve)
                                .catch(() => resolve(inputBuffer));
                        }
                    } catch {
                        resolve(inputBuffer);
                    } finally {
                        try {
                            if (existsSync(inputPath)) unlinkSync(inputPath);
                            if (existsSync(outputPath)) unlinkSync(outputPath);
                        } catch { }
                    }
                });

                gifsicle.on('error', () => {
                    // Если gifsicle не установлен, используем FFmpeg
                    this.compressGifWithFfmpeg(inputBuffer, inputPath, outputPath)
                        .then(resolve)
                        .catch(() => resolve(inputBuffer));
                });

                setTimeout(() => {
                    try { gifsicle.kill('SIGKILL'); } catch { }
                    this.compressGifWithFfmpeg(inputBuffer, inputPath, outputPath)
                        .then(resolve)
                        .catch(() => resolve(inputBuffer));
                }, 10000);

            } catch {
                resolve(inputBuffer);
            }
        });
    }

    /**
     * Сжимает GIF с помощью FFmpeg (запасной вариант)
     */
    private static async compressGifWithFfmpeg(
        originalBuffer: Buffer,
        inputPath: string,
        outputPath: string
    ): Promise<Buffer> {
        return new Promise((resolve) => {
            const ffmpegArgs = [
                '-i', inputPath,
                '-vf', 'fps=8,scale=320:-1:flags=lanczos,split[s0][s1];[s0]palettegen=max_colors=64[p];[s1][p]paletteuse=dither=bayer',
                '-loop', '0',
                '-y',
                outputPath
            ];

            const ffmpeg = spawn('ffmpeg', ffmpegArgs);

            ffmpeg.on('close', (code) => {
                try {
                    if (code === 0 && existsSync(outputPath)) {
                        const compressedBuffer = readFileSync(outputPath);
                        resolve(compressedBuffer);
                    } else {
                        resolve(originalBuffer);
                    }
                } catch {
                    resolve(originalBuffer);
                }
            });

            ffmpeg.on('error', () => {
                resolve(originalBuffer);
            });

            setTimeout(() => {
                try { ffmpeg.kill('SIGKILL'); } catch { }
                resolve(originalBuffer);
            }, 10000);
        });
    }

    /**
     * Ультра-сжатие GIF для Discord (последнее средство)
     */
    private static async ultraCompressGifForDiscord(inputBuffer: Buffer): Promise<Buffer> {
        return new Promise((resolve) => {
            const tempDir = join(process.cwd(), 'temp');
            if (!existsSync(tempDir)) {
                mkdirSync(tempDir, { recursive: true });
            }

            const timestamp = Date.now();
            const inputPath = join(tempDir, `gif_ultra_in_${timestamp}.gif`);
            const outputPath = join(tempDir, `gif_ultra_out_${timestamp}.gif`);

            try {
                writeFileSync(inputPath, inputBuffer);

                // Экстремальное сжатие
                const ffmpegArgs = [
                    '-i', inputPath,
                    '-vf', 'fps=5,scale=240:240:force_original_aspect_ratio=increase:flags=neighbor',
                    '-loop', '0',
                    '-y',
                    outputPath
                ];

                const ffmpeg = spawn('ffmpeg', ffmpegArgs);

                ffmpeg.on('close', (code) => {
                    try {
                        if (code === 0 && existsSync(outputPath)) {
                            const compressedBuffer = readFileSync(outputPath);
                            const originalMB = inputBuffer.length / 1024 / 1024;
                            const compressedMB = compressedBuffer.length / 1024 / 1024;

                            logger.warn(`GIF ultra compressed: ${originalMB.toFixed(2)}MB → ${compressedMB.toFixed(2)}MB (quality severely degraded)`);

                            unlinkSync(inputPath);
                            unlinkSync(outputPath);
                            resolve(compressedBuffer);
                        } else {
                            resolve(inputBuffer);
                        }
                    } catch {
                        resolve(inputBuffer);
                    } finally {
                        try {
                            if (existsSync(inputPath)) unlinkSync(inputPath);
                            if (existsSync(outputPath)) unlinkSync(outputPath);
                        } catch { }
                    }
                });

                ffmpeg.on('error', () => {
                    try {
                        if (existsSync(inputPath)) unlinkSync(inputPath);
                        if (existsSync(outputPath)) unlinkSync(outputPath);
                    } catch { }
                    resolve(inputBuffer);
                });

                setTimeout(() => {
                    try { ffmpeg.kill('SIGKILL'); } catch { }
                    resolve(inputBuffer);
                }, 10000);

            } catch {
                resolve(inputBuffer);
            }
        });
    }

    /**
     * Сжимает изображение для Discord
     */
    private static async compressImageForDiscord(inputBuffer: Buffer): Promise<Buffer> {
        return new Promise((resolve) => {
            const tempDir = join(process.cwd(), 'temp');
            if (!existsSync(tempDir)) {
                mkdirSync(tempDir, { recursive: true });
            }

            const timestamp = Date.now();
            const inputPath = join(tempDir, `img_in_${timestamp}.jpg`);
            const outputPath = join(tempDir, `img_out_${timestamp}.jpg`);

            try {
                writeFileSync(inputPath, inputBuffer);

                // Сжатие JPEG с качеством 60%
                const ffmpegArgs = [
                    '-i', inputPath,
                    '-q:v', '60', // Качество 60%
                    '-compression_level', '6',
                    '-y',
                    outputPath
                ];

                const ffmpeg = spawn('ffmpeg', ffmpegArgs);

                ffmpeg.on('close', (code) => {
                    try {
                        if (code === 0 && existsSync(outputPath)) {
                            const compressedBuffer = readFileSync(outputPath);
                            resolve(compressedBuffer);
                        } else {
                            resolve(inputBuffer);
                        }
                    } catch {
                        resolve(inputBuffer);
                    } finally {
                        try {
                            if (existsSync(inputPath)) unlinkSync(inputPath);
                            if (existsSync(outputPath)) unlinkSync(outputPath);
                        } catch { }
                    }
                });

                ffmpeg.on('error', () => {
                    try {
                        if (existsSync(inputPath)) unlinkSync(inputPath);
                        if (existsSync(outputPath)) unlinkSync(outputPath);
                    } catch { }
                    resolve(inputBuffer);
                });

                setTimeout(() => {
                    try { ffmpeg.kill('SIGKILL'); } catch { }
                    resolve(inputBuffer);
                }, 5000);

            } catch {
                resolve(inputBuffer);
            }
        });
    }

    /**
     * Определяет профиль сжатия
     */
    private static determineCompressionProfile(
        analysis: VideoAnalysis,
        fileSize: number,
        targetPlatform: string,
        qualityProfile: string,
        isLargeFile: boolean
    ): DiscordCompressionProfile | TelegramCompressionProfile {
        const fileSizeMB = fileSize / 1024 / 1024;

        // Если задан конкретный профиль и это Discord
        if (qualityProfile !== 'AUTO' && targetPlatform === 'DISCORD' &&
            this.DISCORD_COMPRESSION_PROFILES[qualityProfile]) {
            return this.DISCORD_COMPRESSION_PROFILES[qualityProfile];
        }

        // Автоматический выбор профиля на основе размера и характеристик
        if (targetPlatform === 'DISCORD') {
            if (fileSizeMB > 15 || isLargeFile) {
                return this.DISCORD_COMPRESSION_PROFILES.EXTREME;
            } else if (fileSizeMB > 10) {
                return this.DISCORD_COMPRESSION_PROFILES.HIGH;
            } else if (fileSizeMB > 5) {
                return this.DISCORD_COMPRESSION_PROFILES.MEDIUM;
            } else {
                return this.DISCORD_COMPRESSION_PROFILES.LOW;
            }
        } else {
            // Для Telegram менее агрессивное сжатие
            return fileSizeMB > 20
                ? this.TELEGRAM_COMPRESSION_PROFILES.HIGH
                : this.TELEGRAM_COMPRESSION_PROFILES.MEDIUM;
        }
    }

    /**
     * Определяет уровень оптимизации
     */
    private static getOptimizationLevel(
        profile: DiscordCompressionProfile | TelegramCompressionProfile
    ): 'low' | 'medium' | 'high' | 'extreme' {
        // Проверяем, это Discord профиль или Telegram профиль
        const isDiscordProfile = 'crf' in profile; // Проверяем наличие поля, уникального для Discord профиля

        if (isDiscordProfile) {
            const discordProfile = profile as DiscordCompressionProfile;
            if (discordProfile.fps <= 5 && discordProfile.width <= 240) return 'extreme';
            if (discordProfile.fps <= 8 && discordProfile.width <= 320) return 'high';
            if (discordProfile.fps <= 10 && discordProfile.width <= 400) return 'medium';
            return 'low';
        } else {
            // Для Telegram профилей
            const telegramProfile = profile as TelegramCompressionProfile;
            if (telegramProfile.fps <= 15 && telegramProfile.width <= 640) return 'medium';
            return 'low';
        }
    }

    /**
     * Применяет экстремальное сжатие
     */
    private static async applyExtremeCompression(
        inputBuffer: Buffer,
        mediaType: string,
        targetPlatform: string
    ): Promise<Buffer> {
        if (mediaType === 'gif') {
            return this.ultraCompressGifForDiscord(inputBuffer);
        } else {
            // Для видео дополнительно уменьшаем разрешение
            return new Promise((resolve) => {
                const tempDir = join(process.cwd(), 'temp');
                if (!existsSync(tempDir)) {
                    mkdirSync(tempDir, { recursive: true });
                }

                const timestamp = Date.now();
                const inputPath = join(tempDir, `extreme_in_${timestamp}.mp4`);
                const outputPath = join(tempDir, `extreme_out_${timestamp}.mp4`);

                try {
                    writeFileSync(inputPath, inputBuffer);

                    const ffmpegArgs = [
                        '-i', inputPath,
                        '-c:v', 'libx264',
                        '-crf', '38',
                        '-preset', 'ultrafast',
                        '-maxrate', '300k',
                        '-bufsize', '600k',
                        '-vf', 'scale=320:240:force_original_aspect_ratio=decrease',
                        '-c:a', 'aac',
                        '-b:a', '32k',
                        '-ar', '22050',
                        '-ac', '1',
                        '-y',
                        outputPath
                    ];

                    const ffmpeg = spawn('ffmpeg', ffmpegArgs);

                    ffmpeg.on('close', (code) => {
                        try {
                            if (code === 0 && existsSync(outputPath)) {
                                const compressedBuffer = readFileSync(outputPath);
                                resolve(compressedBuffer);
                            } else {
                                resolve(inputBuffer);
                            }
                        } catch {
                            resolve(inputBuffer);
                        } finally {
                            try {
                                if (existsSync(inputPath)) unlinkSync(inputPath);
                                if (existsSync(outputPath)) unlinkSync(outputPath);
                            } catch { }
                        }
                    });

                    ffmpeg.on('error', () => {
                        try {
                            if (existsSync(inputPath)) unlinkSync(inputPath);
                            if (existsSync(outputPath)) unlinkSync(outputPath);
                        } catch { }
                        resolve(inputBuffer);
                    });

                    setTimeout(() => {
                        try { ffmpeg.kill('SIGKILL'); } catch { }
                        resolve(inputBuffer);
                    }, 15000);

                } catch {
                    resolve(inputBuffer);
                }
            });
        }
    }

    /**
     * Аварийное сжатие
     */
    private static async emergencyCompress(
        inputBuffer: Buffer,
        mediaType: string,
        targetPlatform: string
    ): Promise<Buffer> {
        if (mediaType === 'animation' || mediaType === 'video') {
            // Для видео просто обрезаем до первых 5 секунд
            return new Promise((resolve) => {
                const tempDir = join(process.cwd(), 'temp');
                if (!existsSync(tempDir)) {
                    mkdirSync(tempDir, { recursive: true });
                }

                const timestamp = Date.now();
                const inputPath = join(tempDir, `emergency_in_${timestamp}.mp4`);
                const outputPath = join(tempDir, `emergency_out_${timestamp}.mp4`);

                try {
                    writeFileSync(inputPath, inputBuffer);

                    const ffmpegArgs = [
                        '-i', inputPath,
                        '-t', '5', // Только первые 5 секунд
                        '-c', 'copy', // Без перекодирования
                        '-y',
                        outputPath
                    ];

                    const ffmpeg = spawn('ffmpeg', ffmpegArgs);

                    ffmpeg.on('close', (code) => {
                        try {
                            if (code === 0 && existsSync(outputPath)) {
                                const compressedBuffer = readFileSync(outputPath);
                                resolve(compressedBuffer);
                            } else {
                                resolve(inputBuffer.slice(0, Math.floor(inputBuffer.length * 0.3))); // Берем только 30% файла
                            }
                        } catch {
                            resolve(inputBuffer.slice(0, Math.floor(inputBuffer.length * 0.3)));
                        } finally {
                            try {
                                if (existsSync(inputPath)) unlinkSync(inputPath);
                                if (existsSync(outputPath)) unlinkSync(outputPath);
                            } catch { }
                        }
                    });

                    ffmpeg.on('error', () => {
                        try {
                            if (existsSync(inputPath)) unlinkSync(inputPath);
                            if (existsSync(outputPath)) unlinkSync(outputPath);
                        } catch { }
                        resolve(inputBuffer.slice(0, Math.floor(inputBuffer.length * 0.3)));
                    });

                    setTimeout(() => {
                        try { ffmpeg.kill('SIGKILL'); } catch { }
                        resolve(inputBuffer.slice(0, Math.floor(inputBuffer.length * 0.3)));
                    }, 5000);

                } catch {
                    resolve(inputBuffer.slice(0, Math.floor(inputBuffer.length * 0.3)));
                }
            });
        } else {
            // Для других типов возвращаем часть файла
            return inputBuffer.slice(0, Math.floor(inputBuffer.length * 0.5));
        }
    }

    /**
     * Анализирует видео
     */
    private static async analyzeVideo(buffer: Buffer, filename?: string): Promise<VideoAnalysis> {
        try {
            const quickInfo = await VideoAnalyzer.getQuickInfo(buffer, filename);

            return {
                duration: quickInfo.duration || 0,
                width: (quickInfo as any).width || 0,
                height: (quickInfo as any).height || 0,
                fps: (quickInfo as any).fps || 15,
                hasAudio: quickInfo.hasAudio || false,
                isGif: quickInfo.isGif || false
            };
        } catch (error) {
            logger.warn('Video analysis failed:', error);

            // Базовые значения по умолчанию
            return {
                duration: 10,
                width: 640,
                height: 360,
                fps: 15,
                hasAudio: false,
                isGif: false
            };
        }
    }

    /**
     * Определяет расширение файла
     */
    private static getFileExtension(
        mimeType: string,
        type: string,
        hasAudio?: boolean,
        isGif?: boolean
    ): string {
        if (isGif) return '.gif';

        if (mimeType) {
            const mimeMap: Record<string, string> = {
                'image/gif': '.gif',
                'image/jpeg': '.jpg',
                'image/png': '.png',
                'image/webp': '.webp',
                'video/mp4': '.mp4',
                'video/webm': '.webm',
                'audio/mpeg': '.mp3',
                'audio/ogg': '.ogg'
            };

            for (const [key, ext] of Object.entries(mimeMap)) {
                if (mimeType.includes(key)) return ext;
            }
        }

        switch (type) {
            case 'animation':
            case 'video':
                return hasAudio ? '.mp4' : '.gif';
            case 'photo':
                return '.jpg';
            case 'audio':
            case 'voice':
                return '.mp3';
            default:
                return '.bin';
        }
    }

    /**
     * Проверяет, поддерживается ли тип медиа
     */
    static isMediaSupported(mediaInfo: MediaInfo): boolean {
        const supportedTypes = [
            'animation',
            'video',
            'document',
            'photo',
            'audio',
            'voice'
        ];

        if (!supportedTypes.includes(mediaInfo.type)) {
            return false;
        }

        const supportedMimeTypes = [
            'video/mp4',
            'video/webm',
            'video/quicktime',
            'image/gif',
            'image/png',
            'image/jpeg',
            'image/webp',
            'audio/mpeg',
            'audio/ogg',
            'audio/wav',
            'audio/webm',
            'application/octet-stream'
        ];

        if (!mediaInfo.mimeType) {
            return true;
        }

        return supportedMimeTypes.some(type => mediaInfo.mimeType.includes(type));
    }

    /**
     * Получает информацию о размере
     */
    static getFileSizeInfo(buffer: Buffer): {
        bytes: number;
        formatted: string;
        mb: number;
    } {
        const bytes = buffer.length;
        const mb = bytes / 1024 / 1024;

        let formatted: string;
        if (mb >= 1) {
            formatted = `${mb.toFixed(2)} MB`;
        } else {
            const kb = bytes / 1024;
            formatted = `${kb.toFixed(2)} KB`;
        }

        return { bytes, formatted, mb };
    }

    /**
     * Создает описание медиа с информацией о сжатии
     */
    static createMediaDescription(mediaInfo: MediaInfo, processedMedia: ProcessedMedia): string {
        const sizeInfo = this.getFileSizeInfo(processedMedia.buffer);
        const originalSizeMB = mediaInfo.fileSize / 1024 / 1024;
        const compressionRatio = ((originalSizeMB - sizeInfo.mb) / originalSizeMB * 100).toFixed(1);

        let description = `📊 *Информация о медиа:*\n\n`;
        description += `📁 Тип: ${this.getMediaTypeName(mediaInfo.type)}\n`;

        if (processedMedia.wasConverted) {
            description += `🔄 Конвертировано: ${mediaInfo.mimeType} → ${processedMedia.mimeType}\n`;
            if (processedMedia.optimizationLevel) {
                description += `⚡ Уровень сжатия: ${processedMedia.optimizationLevel.toUpperCase()}\n`;
            }
            description += `📉 Сжатие: ${compressionRatio}% (${originalSizeMB.toFixed(2)}MB → ${sizeInfo.mb.toFixed(2)}MB)\n`;
        } else {
            description += `📤 Формат: ${processedMedia.mimeType}\n`;
            description += `📏 Размер: ${sizeInfo.formatted}\n`;
        }

        if (mediaInfo.duration) {
            description += `⏱️ Длительность: ${mediaInfo.duration} сек.\n`;
        }

        if (mediaInfo.width && mediaInfo.height) {
            description += `📐 Разрешение: ${mediaInfo.width}×${mediaInfo.height}\n`;
        }

        if (processedMedia.hasAudio !== undefined) {
            description += `🔊 Аудио: ${processedMedia.hasAudio ? '✅ Есть' : '❌ Нет'}\n`;
        }

        if (processedMedia.isGif) {
            description += `🎬 GIF: ✅ Анимирован\n`;
        }

        return description;
    }

    /**
     * Получает человеко-читаемое имя типа медиа
     */
    public static getMediaTypeName(type: string): string {
        const names: Record<string, string> = {
            'animation': '🎬 Анимация (GIF)',
            'video': '🎥 Видео',
            'document': '📄 Документ',
            'photo': '🖼️ Фото',
            'audio': '🎵 Аудио',
            'voice': '🎤 Голосовое сообщение'
        };

        return names[type] || type;
    }

    /**
     * Проверяет возможность отправки файла
     */
    static validateFileSize(buffer: Buffer, maxSizeMB: number = 50): {
        isValid: boolean;
        sizeMB: number;
        maxSizeMB: number;
        message?: string;
    } {
        const sizeMB = buffer.length / 1024 / 1024;

        if (sizeMB > maxSizeMB) {
            return {
                isValid: false,
                sizeMB,
                maxSizeMB,
                message: `Файл слишком большой (${sizeMB.toFixed(2)}MB). Максимум: ${maxSizeMB}MB.`
            };
        }

        return {
            isValid: true,
            sizeMB,
            maxSizeMB
        };
    }
}
