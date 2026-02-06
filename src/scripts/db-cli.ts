#!/usr/bin/env tsx
import 'dotenv/config';
import { logger } from '../utils/logger';
import { DatabaseUtils } from '../utils/db';

async function main() {
    const command = process.argv[2];

    switch (command) {
        case 'clear':
            await clearDatabase();
            break;

        case 'stats':
            await showStats();
            break;

        case 'cleanup':
            await cleanupTempAuth();
            break;

        case 'list-users':
            await listUsers();
            break;

        case 'list-links':
            await listLinks();
            break;

        case 'help':
        case '--help':
        case '-h':
            showHelp();
            break;

        default:
            logger.info('❌ Unknown command. Use --help for usage.');
            process.exit(1);
    }
}

async function clearDatabase() {
    logger.info('⚠️  This will delete ALL data from the database!');
    logger.info('Type "YES" to confirm:');

    // Ждем подтверждения
    const readline = require('readline').createInterface({
        input: process.stdin,
        output: process.stdout
    });

    readline.question('', async (answer: string) => {
        if (answer === 'YES') {
            const success = await DatabaseUtils.clearDatabase();
            if (success) {
                logger.info('✅ Database cleared successfully!');
            } else {
                logger.info('❌ Failed to clear database');
            }
        } else {
            logger.info('❌ Operation cancelled');
        }
        readline.close();
        process.exit(0);
    });
}

async function showStats() {
    const stats = await DatabaseUtils.getStats();
    if (stats) {
        logger.info('📊 Database Statistics:');
        logger.info(`👤 Users: ${stats.users}`);
        logger.info(`🔗 Account Links: ${stats.links}`);
        logger.info(`🔑 Temp Auth Codes: ${stats.tempAuths}`);
        logger.info(`📈 Total Records: ${stats.total}`);
    } else {
        logger.info('❌ Failed to get statistics');
    }
}

async function cleanupTempAuth() {
    const count = await DatabaseUtils.cleanupExpiredTempAuth();
    logger.info(`🗑️  Deleted ${count} expired temp auth codes`);
}

async function listUsers() {
    const users = await DatabaseUtils.listUsers();
    logger.info('👤 Users:');
    users.forEach(user => {
        logger.info(`  ID: ${user.id}`);
        logger.info(`    Telegram: ${user.telegramId || 'none'}`);
        logger.info(`    Discord: ${user.discordId || 'none'}`);
        logger.info(`    Username: ${user.username || 'none'}`);
        logger.info(`    Created: ${user.createdAt.toISOString()}`);
        logger.info('');
    });
}

async function listLinks() {
    const links = await DatabaseUtils.listAccountLinks();
    logger.info('🔗 Account Links:');
    links.forEach(link => {
        logger.info(`  ID: ${link.id}`);
        logger.info(`    User ID: ${link.userId}`);
        logger.info(`    Telegram Chat ID: ${link.telegramChatId || 'none'}`);
        logger.info(`    Discord Channel ID: ${link.discordChannelId || 'none'}`);
        logger.info(`    Sync Direction: ${link.syncDirection}`);
        if ((link as any).user) {
            logger.info(`    User: ${(link as any).user.username || 'unnamed'}`);
            logger.info(`      Telegram: ${(link as any).user.telegramId || 'none'}`);
            logger.info(`      Discord: ${(link as any).user.discordId || 'none'}`);
        }
        logger.info('');
    });
}

function showHelp() {
    logger.info('📚 Database Management CLI');
    logger.info('');
    logger.info('Usage: npm run db <command>');
    logger.info('');
    logger.info('Commands:');
    logger.info('  clear       - Clear entire database (requires confirmation)');
    logger.info('  stats       - Show database statistics');
    logger.info('  cleanup     - Delete expired temp auth codes');
    logger.info('  list-users  - List all users');
    logger.info('  list-links  - List all account links');
    logger.info('  help        - Show this help message');
}

main().catch(console.error);
