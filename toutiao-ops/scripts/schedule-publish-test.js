#!/usr/bin/env node
/**
 * 头条号定时发布测试脚本
 *
 * 用途：快速测试头条号定时发布功能是否正常工作
 * 用法：
 *   node schedule-publish-test.js --title "测试标题" --content-file ./article.md --cover ./cover.png --schedule "2026-06-23T07:00:00"
 *   node schedule-publish-test.js --help
 *
 * 失败时自动降级为保存草稿（--draft-on-fail，默认开启）
 *
 * 依赖：toutiao-ops skill 的 cli 已安装
 */

const { spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');

const CLI_DIR = path.resolve(__dirname, '..', 'cli');
const CLI_ENTRY = path.join(CLI_DIR, 'index.js');

function printUsage() {
  console.log(`
头条号定时发布测试脚本

用法:
  node schedule-publish-test.js [options]

必填参数:
  --title <string>           文章标题（2~30字）
  --content-file <path>      正文 Markdown 文件路径
  --cover <path>             封面图片路径（头条号定时发布必填）
  --schedule <ISO time>      定时发布时间，如 2026-06-23T07:00:00

可选参数:
  --cover-mode <mode>        封面模式：single（默认）/ triple / none
  --draft-on-fail <bool>     定时失败时降级为草稿（默认 true）
  --headless <bool>          无头模式（默认 false，便于观察）
  --help, -h                 显示帮助

示例:
  node schedule-publish-test.js \\
    --title "每日生肖运势指南 | 6月23日 星期二" \\
    --content-file ./article.md \\
    --cover ./cover.png \\
    --schedule "2026-06-23T07:00:00"

退出码:
  0 - 定时发布成功
  1 - 定时发布失败但草稿保存成功
  2 - 完全失败
`);
}

function parseArgs(argv) {
  const opts = {
    title: null,
    contentFile: null,
    cover: null,
    schedule: null,
    coverMode: 'single',
    draftOnFail: true,
    headless: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') { printUsage(); process.exit(0); }
    else if (a === '--title') opts.title = argv[++i];
    else if (a === '--content-file') opts.contentFile = argv[++i];
    else if (a === '--cover') opts.cover = argv[++i];
    else if (a === '--schedule') opts.schedule = argv[++i];
    else if (a === '--cover-mode') opts.coverMode = argv[++i];
    else if (a === '--draft-on-fail') opts.draftOnFail = argv[++i] !== 'false';
    else if (a === '--headless') opts.headless = argv[++i] !== 'false';
  }
  return opts;
}

function validate(opts) {
  const errors = [];
  if (!opts.title) errors.push('--title 必填');
  if (!opts.contentFile) errors.push('--content-file 必填');
  if (!opts.cover) errors.push('--cover 必填（头条号定时发布必须传封面）');
  if (!opts.schedule) errors.push('--schedule 必填');
  if (opts.title && (opts.title.length < 2 || opts.title.length > 30)) {
    errors.push(`--title 长度需在 2~30 字之间，当前 ${opts.title.length} 字`);
  }
  if (opts.contentFile && !fs.existsSync(opts.contentFile)) errors.push(`文件不存在: ${opts.contentFile}`);
  if (opts.cover && !fs.existsSync(opts.cover)) errors.push(`文件不存在: ${opts.cover}`);
  if (opts.schedule && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(opts.schedule)) {
    errors.push(`--schedule 格式错误，应为 ISO 格式如 2026-06-23T07:00:00`);
  }
  if (errors.length) {
    console.error('参数错误:');
    errors.forEach(e => console.error('  ' + e));
    printUsage();
    process.exit(2);
  }
}

function run() {
  const opts = parseArgs(process.argv.slice(2));
  validate(opts);

  const args = [
    CLI_ENTRY, 'publish', 'article',
    '--title', opts.title,
    '--content-file', path.resolve(opts.contentFile),
    '--cover', path.resolve(opts.cover),
    '--cover-mode', opts.coverMode,
    '--schedule', opts.schedule,
  ];
  if (opts.headless) args.push('--headless');

  console.log(`[test] 调用头条号 cli 定时发布...`);
  console.log(`[test]   标题: ${opts.title}`);
  console.log(`[test]   正文: ${opts.contentFile}`);
  console.log(`[test]   封面: ${opts.cover} (模式: ${opts.coverMode})`);
  console.log(`[test]   定时: ${opts.schedule}`);
  console.log('');

  const result = spawnSync(process.execPath, args, {
    cwd: CLI_DIR,
    env: { ...process.env, NODE_OPTIONS: '' },
    stdio: 'inherit',
    encoding: 'utf8',
  });

  if (result.status === 0) {
    console.log('\n[test] ✅ 头条号定时发布成功');
    process.exit(0);
  } else {
    console.log('\n[test] ❌ 头条号定时发布失败');
    if (opts.draftOnFail) {
      console.log('[test] 降级为保存草稿...');
      const draftArgs = [
        CLI_ENTRY, 'publish', 'article',
        '--title', opts.title,
        '--content-file', path.resolve(opts.contentFile),
        '--cover', path.resolve(opts.cover),
        '--cover-mode', opts.coverMode,
        '--draft',
      ];
      if (opts.headless) draftArgs.push('--headless');
      const draftResult = spawnSync(process.execPath, draftArgs, {
        cwd: CLI_DIR,
        env: { ...process.env, NODE_OPTIONS: '' },
        stdio: 'inherit',
        encoding: 'utf8',
      });
      if (draftResult.status === 0) {
        console.log('\n[test] ✅ 草稿保存成功');
        process.exit(1);
      } else {
        console.log('\n[test] ❌ 草稿保存也失败');
        process.exit(2);
      }
    } else {
      process.exit(2);
    }
  }
}

run();
