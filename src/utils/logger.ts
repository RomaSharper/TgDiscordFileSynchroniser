import { env } from "../config/env";

type LogLevel = "debug" | "info" | "warn" | "error";

const LEVELS: Record<LogLevel, number> = {
    debug: 0,
    info: 1,
    warn: 2,
    error: 3,
};

const COLORS: Record<LogLevel, string> = {
    debug: "\x1b[36m", // Cyan
    info: "\x1b[32m",  // Green
    warn: "\x1b[33m",  // Yellow
    error: "\x1b[31m", // Red
};

const RESET = "\x1b[0m";

class Logger {
    private minLevel: number;

    constructor(level: LogLevel = "info") {
        this.minLevel = LEVELS[level] || LEVELS.info;
    }

    private log(level: LogLevel, message: string, ...args: any[]) {
        if (LEVELS[level] < this.minLevel) return;

        const timestamp = new Date().toISOString();
        const color = COLORS[level];
        const levelStr = level.toUpperCase().padEnd(5);
        
        console.log(
            `${color}[${timestamp}] [${levelStr}]${RESET}`,
            message,
            ...args
        );
    }

    debug(message: string, ...args: any[]) {
        this.log("debug", message, ...args);
    }

    info(message: string, ...args: any[]) {
        this.log("info", message, ...args);
    }

    warn(message: string, ...args: any[]) {
        this.log("warn", message, ...args);
    }

    error(message: string, error?: any, ...args: any[]) {
        if (error instanceof Error) {
            this.log("error", message, error.message, error.stack, ...args);
        } else {
            this.log("error", message, error, ...args);
        }
    }
}

export const logger = new Logger(env.logLevel as LogLevel);
