#!/usr/bin/env node

import { Command } from 'commander';
import { checkLogin, doLogin, doLogout, listAccounts } from './src/auth.js';
import { publishArticle } from './src/publish-article.js';
import { publishEvent } from './src/publish-event.js';

const program = new Command();

program
  .name('baijiahao')
  .description('百家号创作者平台运营自动化工具')
  .version('1.0.0')
  .option('--account <name>', '指定操作的账号（默认 default）', 'default');

// ── auth ──
const auth = program.command('auth');

auth
  .command('check')
  .description('检测百家号登录状态')
  .option('--headless', '无头模式运行')
  .action(async (opts) => {
    await run(checkLogin, opts);
  });

auth
  .command('login')
  .description('打开浏览器手动扫码登录')
  .action(async (opts) => {
    await run(doLogin, opts);
  });

auth
  .command('logout')
  .description('清除登录缓存')
  .action(async (opts) => {
    await run(doLogout, opts);
  });

auth
  .command('list')
  .description('列出所有已保存的账号')
  .action(async () => {
    await run(listAccounts, {});
  });

// ── publish ──
const publish = program.command('publish');

publish
  .command('article')
  .description('发布图文文章到百家号')
  .requiredOption('--title <title>', '文章标题')
  .option('--content <content>', '文章正文')
  .option('--content-file <path>', '从文件读取正文（支持 .md）')
  .option('--format <format>', '正文格式: text / markdown（默认 markdown）', 'markdown')
  .option('--cover <path>', '封面图片路径')
  .option('--original', '勾选"声明原创"')
  .option('--category <category>', '文章分类')
  .option('--draft', '存为草稿而非直接发布')
  .option('--schedule <datetime>', '定时发布时间（ISO格式，如 2026-05-18T23:59:00）')
  .option('--strip-title', '从正文中去除与标题匹配的行')
  .option('--keep-open', '执行完后不关闭浏览器，等待用户按回车确认')
  .option('--headless', '无头模式运行')
  .action(async (opts) => {
    await run(publishArticle, opts);
  });

publish
  .command('event')
  .description('发布/定时发布百家号动态')
  .option('--title <title>', '动态标题（2~30字，可选）')
  .option('--content <content>', '正文文本')
  .option('--content-file <path>', '从文件读取正文（支持 .md）')
  .option('--format <format>', '正文格式: text / markdown（默认 text）', 'text')
  .option('--images <paths>', '图片路径（逗号分隔，如 img1.png,img2.png）')
  .option('--image-urls <urls>', '图片URL（逗号分隔，远程图片地址）')
  .option('--ai-generated', '勾选"创作声明 > 采用AI生成内容"')
  .option('--draft', '存为草稿而非直接发布')
  .option('--schedule <datetime>', '定时发布时间（ISO格式，如 2026-05-18T23:59:00）')
  .option('--keep-open', '执行完后不关闭浏览器，等待用户按回车确认')
  .option('--headless', '无头模式运行')
  .action(async (opts) => {
    await run(publishEvent, opts);
  });

// ── runner ──
async function run(fn, subOpts) {
  try {
    const globalOpts = program.opts();
    const opts = { ...subOpts, account: globalOpts.account };
    const result = await fn(opts);
    console.log(JSON.stringify(result, null, 2));
    process.exit(0);
  } catch (err) {
    console.error(JSON.stringify({ error: err.message, stack: err.stack }, null, 2));
    process.exit(1);
  }
}

program.parse();
