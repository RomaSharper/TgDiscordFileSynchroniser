import { env } from "process";
import { logger } from "./logger";

/**
 * Получает прямую ссылку на GIF через Tenor API
 */
export async function getTenorDirectUrl(tenorUrl: string): Promise<string | null> {
    try {
        // Извлекаем ID из Tenor URL
        // Пример: https://tenor.com/view/wideboink-cat-boink-cat-boink-gif-4293569947606972768
        const idMatch = tenorUrl.match(/gif-(\d+)$/) || tenorUrl.match(/-(\d+)$/);

        if (!idMatch) {
            logger.warn(`Could not extract ID from Tenor URL: ${tenorUrl}`);
            return null;
        }

        const tenorId = idMatch[1];
        logger.info(`Tenor ID extracted: ${tenorId}`);

        // Используем Tenor API v1
        const apiKey = env.tenorApiKey || 'LIVDSRZULELA'; // Публичный демо ключ
        const apiUrl = `https://g.tenor.com/v1/gifs?ids=${tenorId}&key=${apiKey}`;

        logger.info(`Calling Tenor API: ${apiUrl}`);

        const response = await fetch(apiUrl, {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                'Accept': 'application/json'
            }
        });

        if (!response.ok) {
            throw new Error(`Tenor API error: ${response.status} ${response.statusText}`);
        }

        const data = await response.json() as TenorApiResponse;

        if (!data.results || data.results.length === 0) {
            logger.warn(`No results from Tenor API for ID: ${tenorId}`);
            return null;
        }

        // Получаем лучший формат GIF
        const gif = data.results[0];
        const media = gif.media[0];

        // Приоритет: gif > mediumgif > tinygif > nanogif
        const directUrl = media.gif?.url ||
            media.mediumgif?.url ||
            media.tinygif?.url ||
            media.nanogif?.url;

        if (directUrl) {
            logger.info(`Got direct GIF URL from Tenor API: ${directUrl}`);
            return directUrl;
        }

        logger.warn(`No GIF URL found in Tenor API response`);
        return null;

    } catch (error) {
        logger.error(`Tenor API error for URL ${tenorUrl}:`, error);
        return null;
    }
}

// Типы для Tenor API
interface TenorApiResponse {
    results: TenorGif[];
    next: string;
}

interface TenorGif {
    id: string;
    title: string;
    media: TenorMedia[];
    created: number;
    itemurl: string;
    hasaudio: boolean;
    tags: string[];
    content_description: string;
    flags: string[];
}

interface TenorMedia {
    [key: string]: {
        url: string;
        duration: number;
        preview: string;
        dims: number[];
        size: number;
    };
}
