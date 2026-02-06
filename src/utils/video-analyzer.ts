import ffmpeg from 'fluent-ffmpeg';
import { logger } from './logger';
import { existsSync, mkdirSync, writeFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import ffprobePath from '@ffprobe-installer/ffprobe';

// Устанавливаем путь к ffprobe
ffmpeg.setFfprobePath(ffprobePath.path);

export interface VideoInfo {
    hasAudio: boolean;
    duration: number;
    width: number;
    height: number;
    bitrate: number;
    codec: string;
    audioCodec?: string;
    videoCodec?: string;
    isLikelyGif: boolean;
    frameRate: number;
    fileSize: number;
    metadata: any;
}

export class VideoAnalyzer {
    /**
     * Анализирует видео файл для определения характеристик
     */
    static async analyzeVideo(buffer: Buffer, fileName?: string): Promise<VideoInfo> {
        return new Promise((resolve, reject) => {
            const tempDir = join(process.cwd(), 'temp');
            if (!existsSync(tempDir)) {
                mkdirSync(tempDir, { recursive: true });
            }

            const timestamp = Date.now();
            const inputPath = join(tempDir, `analyze_${timestamp}.mp4`);

            try {
                writeFileSync(inputPath, buffer);

                ffmpeg.ffprobe(inputPath, async (err, metadata) => {
                    try {
                        // Удаляем временный файл
                        if (existsSync(inputPath)) {
                            unlinkSync(inputPath);
                        }

                        if (err) {
                            logger.warn('FFprobe error, using fallback analysis:', err.message);
                            // Используем fallback анализ
                            const fallbackInfo = await this.fallbackAnalyze(buffer, fileName);
                            resolve(fallbackInfo);
                            return;
                        }

                        const streams = metadata.streams || [];
                        const format = metadata.format || {};

                        // Определяем наличие аудио
                        const audioStreams = streams.filter(s => s.codec_type === 'audio');
                        const hasAudio = audioStreams.length > 0;

                        // Определяем видео характеристики
                        const videoStreams = streams.filter(s => s.codec_type === 'video');
                        const videoStream = videoStreams[0] || {};

                        // Получаем кодек
                        const videoCodec = videoStream.codec_name || '';
                        const audioCodec = audioStreams[0]?.codec_name || '';

                        // Получаем разрешение
                        const width = videoStream.width || 0;
                        const height = videoStream.height || 0;

                        // Получаем длительность
                        let duration = format.duration || 0;
                        if (duration === 0 && videoStream.duration) {
                            duration = parseFloat(videoStream.duration);
                        }

                        // Получаем FPS
                        let frameRate = 0;
                        if (videoStream.r_frame_rate) {
                            const [num, den] = videoStream.r_frame_rate.split('/').map(Number);
                            frameRate = den ? num / den : num;
                        }

                        // Определяем, похоже ли на GIF
                        const isLikelyGif = this.determineIfGifLike({
                            duration,
                            width,
                            height,
                            frameRate,
                            videoCodec,
                            fileSize: buffer.length,
                            hasAudio,
                            fileName,
                            metadata
                        });

                        const result: VideoInfo = {
                            hasAudio,
                            duration,
                            width,
                            height,
                            bitrate: format.bit_rate || 0,
                            codec: videoCodec,
                            audioCodec,
                            videoCodec,
                            isLikelyGif,
                            frameRate,
                            fileSize: buffer.length,
                            metadata
                        };

                        logger.info('Video analysis result:', {
                            hasAudio,
                            duration,
                            resolution: `${width}x${height}`,
                            codec: videoCodec,
                            isLikelyGif,
                            frameRate
                        });

                        resolve(result);
                    } catch (error) {
                        // Удаляем временный файл при ошибке
                        try {
                            if (existsSync(inputPath)) {
                                unlinkSync(inputPath);
                            }
                        } catch (unlinkError) {
                            // Игнорируем ошибку удаления
                        }

                        logger.error('Error in ffprobe callback:', error);
                        const fallbackInfo = await this.fallbackAnalyze(buffer, fileName);
                        resolve(fallbackInfo);
                    }
                });
            } catch (error) {
                logger.error('Error setting up video analysis:', error);
                const fallbackInfo = this.fallbackAnalyze(buffer, fileName);
                resolve(fallbackInfo);
            }
        });
    }

    /**
     * Fallback анализ при ошибке ffprobe
     */
    private static async fallbackAnalyze(buffer: Buffer, fileName?: string): Promise<VideoInfo> {
        logger.info('Using fallback video analysis');

        const fileSize = buffer.length;
        const fileNameLower = fileName?.toLowerCase() || '';

        // Эвристики для определения GIF
        const gifIndicators = [];

        // 1. По имени файла
        if (fileNameLower.includes('.gif') || fileNameLower.includes('gif')) {
            gifIndicators.push('name');
        }

        // 2. По размеру файла (GIF обычно до 20MB)
        if (fileSize < 20 * 1024 * 1024) {
            gifIndicators.push('size');
        }

        // 3. По первым байтам файла (сигнатура GIF)
        const header = buffer.slice(0, 6).toString();
        if (header === 'GIF87a' || header === 'GIF89a') {
            gifIndicators.push('signature');
        }

        // 4. Проверка на MP4 (GIF от Telegram часто отправляются как MP4)
        const mp4Signature = buffer.slice(4, 8).toString();
        const isMp4 = mp4Signature === 'ftyp';

        const isLikelyGif = gifIndicators.length > 0 || !isMp4;

        // Для GIF обычно нет звука
        const hasAudio = !isLikelyGif;

        return {
            hasAudio,
            duration: 0,
            width: 0,
            height: 0,
            bitrate: 0,
            codec: isLikelyGif ? 'gif' : 'unknown',
            isLikelyGif,
            frameRate: isLikelyGif ? 15 : 30, // Предполагаемые значения
            fileSize,
            metadata: {}
        };
    }

    /**
     * Определяет, похоже ли видео на GIF
     */
    private static determineIfGifLike(params: {
        duration: number;
        width: number;
        height: number;
        frameRate: number;
        videoCodec: string;
        fileSize: number;
        hasAudio: boolean;
        fileName?: string;
        metadata: any;
    }): boolean {
        const {
            duration,
            width,
            height,
            frameRate,
            videoCodec,
            fileSize,
            hasAudio,
            fileName,
            metadata
        } = params;

        const indicators = [];

        // 1. По кодекам
        const gifLikeCodecs = ['gif', 'apng', 'webp'];
        if (gifLikeCodecs.some(codec => videoCodec.toLowerCase().includes(codec))) {
            indicators.push('codec');
        }

        // 2. По наличию аудио (GIF не имеет звука)
        if (!hasAudio) {
            indicators.push('no_audio');
        }

        // 3. По длительности (GIF обычно короткие)
        if (duration > 0 && duration <= 10) {
            indicators.push('short_duration');
        }

        // 4. По FPS (GIF часто имеют 15-20 FPS)
        if (frameRate > 0 && frameRate <= 20) {
            indicators.push('low_fps');
        }

        // 5. По разрешению (GIF часто имеют небольшие размеры)
        const totalPixels = width * height;
        if (totalPixels > 0 && totalPixels <= 640 * 480) {
            indicators.push('low_resolution');
        }

        // 6. По размеру файла
        if (fileSize < 10 * 1024 * 1024) {
            indicators.push('small_size');
        }

        // 7. По имени файла
        if (fileName && fileName.toLowerCase().includes('gif')) {
            indicators.push('file_name');
        }

        // 8. Проверка метаданных для GIF в MP4 (от Telegram)
        if (metadata.streams) {
            const videoStream = metadata.streams.find((s: any) => s.codec_type === 'video');
            if (videoStream) {
                // GIF в MP4 часто имеют определенные характеристики
                const isVideoCodecH264 = videoStream.codec_name === 'h264';
                const isProfileBaseline = videoStream.profile && videoStream.profile.includes('Baseline');
                const hasNoBframes = videoStream.has_b_frames === 0;

                if (isVideoCodecH264 && isProfileBaseline && hasNoBframes) {
                    indicators.push('gif_in_mp4');
                }
            }
        }

        logger.info(`GIF detection indicators (${indicators.length}):`, indicators);

        // Если есть хотя бы 3 индикатора, считаем что это GIF
        return indicators.length >= 3;
    }

    /**
     * Проверяет наличие аудио в видео
     */
    static async hasAudio(buffer: Buffer): Promise<boolean> {
        try {
            const info = await this.analyzeVideo(buffer);
            return info.hasAudio;
        } catch (error) {
            logger.error('Error checking audio:', error);
            return false;
        }
    }

    /**
     * Проверяет, является ли файл GIF
     */
    static async isGif(buffer: Buffer, fileName?: string): Promise<boolean> {
        try {
            // Быстрая проверка по сигнатуре
            const header = buffer.slice(0, 6).toString();
            if (header === 'GIF87a' || header === 'GIF89a') {
                return true;
            }

            // Проверка по имени файла
            if (fileName && fileName.toLowerCase().endsWith('.gif')) {
                return true;
            }

            // Полный анализ
            const info = await this.analyzeVideo(buffer, fileName);
            return info.isLikelyGif;
        } catch (error) {
            logger.error('Error checking if GIF:', error);
            // При ошибке проверяем по имени файла
            return fileName ? fileName.toLowerCase().includes('gif') : false;
        }
    }

    /**
     * Получает информацию о видео без глубокого анализа
     */
    static async getQuickInfo(buffer: Buffer, fileName?: string): Promise<{
        hasAudio: boolean;
        isGif: boolean;
        duration: number;
        size: number;
    }> {
        try {
            // Первая быстрая проверка
            const isLikelyGif = await this.isGif(buffer, fileName);

            // Если явно GIF, аудио точно нет
            if (isLikelyGif) {
                return {
                    hasAudio: false,
                    isGif: true,
                    duration: 0,
                    size: buffer.length
                };
            }

            // Для остальных делаем быстрый анализ
            const tempDir = join(process.cwd(), 'temp');
            if (!existsSync(tempDir)) {
                mkdirSync(tempDir, { recursive: true });
            }

            const timestamp = Date.now();
            const inputPath = join(tempDir, `quick_${timestamp}.mp4`);

            writeFileSync(inputPath, buffer);

            return new Promise((resolve) => {
                ffmpeg.ffprobe(inputPath, (err, metadata) => {
                    try {
                        if (existsSync(inputPath)) {
                            unlinkSync(inputPath);
                        }

                        if (err) {
                            logger.info('Quick analysis failed, using fallback');
                            resolve({
                                hasAudio: false,
                                isGif: false,
                                duration: 0,
                                size: buffer.length
                            });
                            return;
                        }

                        const streams = metadata.streams || [];
                        const hasAudio = streams.some(s => s.codec_type === 'audio');
                        const duration = metadata.format?.duration || 0;

                        resolve({
                            hasAudio,
                            isGif: false,
                            duration,
                            size: buffer.length
                        });
                    } catch (error) {
                        logger.info('Error in quick analysis:', error);
                        resolve({
                            hasAudio: false,
                            isGif: false,
                            duration: 0,
                            size: buffer.length
                        });
                    }
                });
            });
        } catch (error) {
            logger.error('Error in quick info:', error);
            return {
                hasAudio: false,
                isGif: fileName ? fileName.toLowerCase().includes('gif') : false,
                duration: 0,
                size: buffer.length
            };
        }
    }
}
