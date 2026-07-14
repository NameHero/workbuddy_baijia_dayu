#!/usr/bin/env node
import { Command } from 'commander';
import { checkLogin, doLogin, doLogout, listAccounts } from './src/auth.js';
import { publishArticle } from './src/publish-article.js';

const program = new Command();

program
  .name('dayu-ops')
  .description('大鱼号运营助手')
  .version('1.0.0');

// ── auth ──
const authCmd = program.command('auth').description('账号管理');

authCmd
  .command('login')
  .description('扫码登录大鱼号')
  .option('--account <name>', '账号别名', 'default')
  .action(async (opts) => {
    try {
      const result = await doLogin(opts);
      console.log(JSON.stringify(result, null, 2));
    } catch (err) {
      console.error(JSON.stringify({ success: false, error: err.message }));
      process.exit(1);
    }
  });

authCmd
  .command('status')
  .description('检查登录状态')
  .option('--account <name>', '账号别名', 'default')
  .action(async (opts) => {
    try {
      const result = await checkLogin(opts);
      console.log(JSON.stringify(result, null, 2));
    } catch (err) {
      console.error(JSON.stringify({ success: false, error: err.message }));
      process.exit(1);
    }
  });

authCmd
  .command('logout')
  .description('退出登录并清除缓存')
  .option('--account <name>', '账号别名', 'default')
  .action(async (opts) => {
    try {
      const result = await doLogout(opts);
      console.log(JSON.stringify(result, null, 2));
    } catch (err) {
      console.error(JSON.stringify({ success: false, error: err.message }));
      process.exit(1);
    }
  });

authCmd
  .command('list')
  .description('列出所有已保存的账号')
  .action(async () => {
    try {
      const result = await listAccounts();
      console.log(JSON.stringify(result, null, 2));
    } catch (err) {
      console.error(JSON.stringify({ success: false, error: err.message }));
      process.exit(1);
    }
  });

// ── publish ──
const publishCmd = program.command('publish').description('内容发布');

publishCmd
  .command('article')
  .description('发布图文文章')
  .requiredOption('--title <title>', '文章标题')
  .option('--content <text>', '正文内容')
  .option('--content-file <path>', '从文件读取正文')
  .option('--cover <path>', '封面图片路径')
  .option('--draft', '存为草稿')
  .option('--schedule <datetime>', '定时发布时间（ISO格式，如 2026-05-18T23:59:00）')
  .option('--strip-title', '从正文中去除与标题匹配的行')
  .option('--account <name>', '账号别名', 'default')
  .action(async (opts) => {
    try {
      if (!opts.content && !opts.contentFile) {
        throw new Error('请提供 --content 或 --content-file');
      }
      const result = await publishArticle(opts);
      console.log(JSON.stringify(result, null, 2));
    } catch (err) {
      console.error(JSON.stringify({ success: false, error: err.message }));
      process.exit(1);
    }
  });

program.parse();
