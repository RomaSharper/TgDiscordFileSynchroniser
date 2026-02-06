import os from 'os';
import path from 'path';
import fs from 'fs/promises';
import ffmpeg from 'fluent-ffmpeg';

export const convertMp4ToGif = async (mp4Buffer: Buffer): Promise<Buffer> => new Promise((resolve, reject) => {
    // Создаем временный файл
    const tempDir = os.tmpdir();
    const inputPath = path.join(tempDir, `input_${Date.now()}.mp4`);
    const outputPath = path.join(tempDir, `output_${Date.now()}.gif`);

    // Записываем MP4 во временный файл
    fs.writeFile(inputPath, mp4Buffer)
        .then(() => {
            // Конвертируем с помощью ffmpeg
            ffmpeg(inputPath)
                .output(outputPath)
                .outputOptions([
                    '-vf', 'fps=10,scale=320:-1:flags=lanczos',
                    '-c:v', 'gif'
                ])
                .on('end', async () => {
                    try {
                        // Читаем результат
                        const gifBuffer = await fs.readFile(outputPath);

                        // Удаляем временные файлы
                        await Promise.all([
                            fs.unlink(inputPath).catch(() => { }),
                            fs.unlink(outputPath).catch(() => { })
                        ]);

                        resolve(gifBuffer);
                    } catch (error) {
                        reject(error);
                    }
                })
                .on('error', reject)
                .run();
        })
        .catch(reject);
});
