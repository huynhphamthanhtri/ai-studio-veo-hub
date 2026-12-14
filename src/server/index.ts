import { SERVER_HOST, SERVER_PORT, loadSettings } from '../core/config.js';
import { startHubServer } from './app.js';

const instance = await startHubServer({ port: SERVER_PORT, host: SERVER_HOST });
const settings = loadSettings();

console.log(`\n🎬  AI STUDIO VEO HUB đang chạy tại: ${instance.baseUrl}`);
console.log(`📂 Thư mục Output MP4: ${settings.outputDir}`);
console.log(`🔌 Antigravity MCP: npm run mcp (tự động kết nối tới server này)\n`);

async function gracefulShutdown() {
  console.log('\n🛑 Đang đóng tất cả Chrome workers và tắt Veo Hub...');
  await instance.close();
  process.exit(0);
}

process.on('SIGINT', gracefulShutdown);
process.on('SIGTERM', gracefulShutdown);
