import { chromium } from 'playwright-extra';
import StealthPlugin from 'puppeteer-extra-plugin-stealth';
import { homedir } from 'os';
import { join } from 'path';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'fs';

chromium.use(StealthPlugin());

const BASE_DIR = join(homedir(), '.baijiahao-ops');
const DEFAULT_ACCOUNT = 'default';

const DEFAULT_VIEWPORT = { width: 1440, height: 900 };

const LAUNCH_ARGS = [
  '--disable-blink-features=AutomationControlled',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-infobars',
];

export function getAccountDir(account) {
  return join(BASE_DIR, 'accounts', account || DEFAULT_ACCOUNT);
}

export function getBrowserDataDir(account) {
  return join(getAccountDir(account), 'browser-data');
}

export function getScreenshotDir(account) {
  return join(getAccountDir(account), 'screenshots');
}

export function getStateFile(account) {
  return join(getAccountDir(account), 'state.json');
}

/**
 * 启动浏览器上下文。
 * 使用 launch() + newContext() 代替 launchPersistentContext()，避免沙箱权限问题。
 * 会话数据按账号隔离，保存在 ~/.baijiahao-ops/accounts/<name>/state.json。
 */
export async function launchBrowser(opts = {}) {
  const headless = Boolean(opts.headless);
  const stateFile = getStateFile(opts.account);
  
  const launchOptions = {
    headless,
    args: LAUNCH_ARGS,
    ignoreDefaultArgs: ['--enable-automation'],
  };
  
  const contextOptions = {
    viewport: DEFAULT_VIEWPORT,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    permissions: [],
    geolocation: undefined,
  };
  
  // 如果已存在登录状态，加载它
  if (existsSync(stateFile)) {
    try {
      const state = JSON.parse(readFileSync(stateFile, 'utf-8'));
      // 使用 addCookies 手动加载 cookies（更可靠）
      if (state.cookies && state.cookies.length > 0) {
        contextOptions.storageState = state;
      }
      console.error('[info] 已加载登录状态:', stateFile);
    } catch (e) {
      console.error('[warn] 加载登录状态失败:', e.message);
    }
  }
  
  const browser = await chromium.launch(launchOptions);
  const context = await browser.newContext(contextOptions);
  
  // 保存 account 到 context 以便关闭时保存状态
  context._account = opts.account || DEFAULT_ACCOUNT;
  
  try {
    await context.grantPermissions([], { origin: 'https://baijiahao.baidu.com' });
  } catch {}
  
  const page = context.pages()[0] || await context.newPage();
  return { browser, context, page };
}

export async function closeBrowser(context) {
  if (context) {
    // 保存登录状态
    try {
      const state = await context.storageState();
      const stateFile = getStateFile(context._account);
      const stateDir = getAccountDir(context._account);
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(stateFile, JSON.stringify(state, null, 2));
      console.error('[info] 登录状态已保存:', stateFile);
    } catch (e) {
      console.error('[warn] 保存登录状态失败:', e.message);
    }
    
    await context.close();
  }
}

export function sleep(min = 200, max = 800) {
  const ms = Math.floor(Math.random() * (max - min + 1)) + min;
  return new Promise((r) => setTimeout(r, ms));
}

export async function humanType(page, selector, text) {
  await page.click(selector);
  for (const ch of text) {
    await page.keyboard.type(ch, { delay: 50 + Math.random() * 120 });
  }
}

export async function waitForStable(page, timeout = 10000) {
  await page.waitForLoadState('networkidle', { timeout }).catch(() => {});
}

/**
 * 关闭页面上所有弹窗、模态框、横幅等遮挡物。
 * 百家号后台常见遮挡：活动弹窗、新手引导、权限提示、AI工具教程等。
 */
export async function dismissOverlays(page) {
  try {
    await page.context().grantPermissions([], { origin: 'https://baijiahao.baidu.com' });
  } catch {}
  
  for (let round = 0; round < 5; round++) {
    await sleep(600, 1000);
    
    const closed = await page.evaluate(() => {
      let count = 0;
      
      // ── 1. 点击关闭按钮（X 按钮） ──
      const closeSelectors = [
        '.close-btn',
        '[class*="modal"] [class*="close"]',
        '[class*="dialog"] [class*="close"]',
        '[class*="popup"] [class*="close"]',
        '[role="dialog"] [class*="close"]',
        '[class*="banner"] [class*="close"]',
        '[class*="toast"] [class*="close"]',
        '[class*="guide"] [class*="close"]',
        '[class*="tip"] [class*="close"]',
        '.ant-modal-close',
        '.ant-modal-mask',
        '[class*="close-icon"]',
        '[class*="closeBtn"]',
        'i[class*="close"]',
        'span[class*="close"]',
      ];
      for (const sel of closeSelectors) {
        document.querySelectorAll(sel).forEach(el => {
          try { if (typeof el.click === 'function') el.click(); count++; } catch {}
        });
      }
      
      // ── 2. 点击 dismiss 文字按钮 ──
      const dismissTexts = ['我知道了', '已知悉', '知道了', '关闭', '不再提示', '稍后再说', '取消', '跳过', '暂不', '完成', '结束'];
      const allButtons = document.querySelectorAll('button, [role="button"], a, span, div');
      for (const btn of allButtons) {
        const text = btn.textContent?.trim();
        if (text && dismissTexts.some(t => text === t || text.startsWith(t))) {
          try {
            const rect = btn.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && rect.width < 400) {
              btn.click();
              count++;
            }
          } catch {}
        }
      }
      
      // ── 3. 点击"下一步"类教程按钮（快速跳过多步引导） ──
      const nextTexts = ['下一步', '继续', 'Next', 'next'];
      for (const btn of allButtons) {
        const text = btn.textContent?.trim();
        if (text && nextTexts.some(t => text === t || text.startsWith(t))) {
          try {
            const rect = btn.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && rect.width < 300) {
              btn.click();
              count++;
            }
          } catch {}
        }
      }
      
      // ── 4. 隐藏 modal 遮罩层 ──
      document.querySelectorAll('.ant-modal-wrap, .ant-modal-mask, [class*="modal-mask"], [class*="modal-wrap"]').forEach(el => {
        el.style.display = 'none';
        count++;
      });
      
      // ── 5. 强制隐藏常见的教程/引导层 ──
      const overlaySelectors = [
        '[class*="guide"]',
        '[class*="tutorial"]',
        '[class*="intro"]',
        '[class*="onboarding"]',
        '[class*="walkthrough"]',
        '[class*="step-guide"]',
        '[class*="newbie"]',
        '[class*="coach-mark"]',
      ];
      for (const sel of overlaySelectors) {
        document.querySelectorAll(sel).forEach(el => {
          try {
            el.style.display = 'none';
            el.style.visibility = 'hidden';
            el.style.pointerEvents = 'none';
            count++;
          } catch {}
        });
      }
      
      // ── 6. 检测固定定位的遮罩层并隐藏 ──
      document.querySelectorAll('div').forEach(el => {
        const style = window.getComputedStyle(el);
        if (style.position === 'fixed' && parseInt(style.zIndex) > 1000) {
          const rect = el.getBoundingClientRect();
          if (rect.width >= window.innerWidth * 0.8 && rect.height >= window.innerHeight * 0.8) {
            const bg = style.backgroundColor;
            if (bg.includes('rgba') && (bg.includes('0.4') || bg.includes('0.5') || bg.includes('0.6') || bg.includes('0.7'))) {
              el.style.display = 'none';
              count++;
            }
          }
        }
      });
      
      return count;
    });
    
    if (closed === 0) break;
  }
  
  await page.keyboard.press('Escape').catch(() => {});
  await sleep(500, 800);
}

export async function browserFetch(page, url, fetchOpts = {}) {
  return page.evaluate(async ({ url, opts }) => {
    const res = await fetch(url, {
      credentials: 'include',
      ...opts,
    });
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('json')) {
      return { ok: res.ok, status: res.status, data: await res.json() };
    }
    return { ok: res.ok, status: res.status, data: await res.text() };
  }, { url, opts: fetchOpts });
}
