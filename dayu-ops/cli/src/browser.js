import { chromium } from 'playwright';
import { homedir } from 'os';
import { join } from 'path';
import { mkdirSync, existsSync, readFileSync, writeFileSync } from 'fs';

const BASE_DIR = join(homedir(), '.dayu-ops');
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

export function getCookiePath(account) {
  return join(getAccountDir(account), 'cookies.json');
}

/**
 * 启动浏览器（非持久化上下文）。
 * 每次启动全新的浏览器实例，避免 persistent context 的锁文件冲突。
 * 登录状态通过 cookie 文件保存和恢复。
 *
 * @param {object} opts
 * @param {string} [opts.account="default"]
 * @param {boolean} [opts.headless=false]
 * @returns {{ browser: Browser, context: BrowserContext, page: Page }}
 */
export async function launchBrowser(opts = {}) {
  const accountDir = getAccountDir(opts.account);
  mkdirSync(accountDir, { recursive: true });
  mkdirSync(getScreenshotDir(opts.account), { recursive: true });

  const headless = Boolean(opts.headless);

  const browser = await chromium.launch({
    headless,
    args: LAUNCH_ARGS,
  });

  const context = await browser.newContext({
    viewport: DEFAULT_VIEWPORT,
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    ignoreHTTPSErrors: true,
  });

  // 尝试从 cookie 文件恢复登录状态
  const cookiePath = getCookiePath(opts.account);
  if (existsSync(cookiePath)) {
    try {
      const cookies = JSON.parse(readFileSync(cookiePath, 'utf-8'));
      if (Array.isArray(cookies) && cookies.length > 0) {
        await context.addCookies(cookies);
      }
    } catch {}
  }

  const page = await context.newPage();
  return { browser, context, page };
}

/**
 * 关闭浏览器并保存 cookie。
 */
export async function closeBrowser(browser, context, opts = {}) {
  // 保存当前 cookie 以便下次恢复
  if (context) {
    try {
      const cookies = await context.cookies();
      const cookiePath = getCookiePath(opts.account);
      if (cookies.length > 0) {
        writeFileSync(cookiePath, JSON.stringify(cookies, null, 2));
      }
    } catch {}
  }

  if (browser) {
    await browser.close();
  }
}

export function sleep(min = 200, max = 800) {
  const ms = Math.floor(Math.random() * (max - min + 1)) + min;
  return new Promise((r) => setTimeout(r, ms));
}

export async function waitForStable(page, timeout = 10000) {
  await page.waitForLoadState('networkidle', { timeout }).catch(() => {});
}

export async function dismissOverlays(page) {
  for (let round = 0; round < 3; round++) {
    await sleep(500, 800);
    const closed = await page.evaluate(() => {
      let count = 0;
      const closeSelectors = [
        '[class*="modal"] [class*="close"]',
        '[class*="dialog"] [class*="close"]',
        '[class*="popup"] [class*="close"]',
        '[class*="banner"] [class*="close"]',
      ];
      for (const sel of closeSelectors) {
        document.querySelectorAll(sel).forEach(el => {
          try { if (typeof el.click === 'function') el.click(); count++; } catch {}
        });
      }
      const dismissTexts = ['我知道了', '关闭', '取消', '跳过'];
      const allButtons = document.querySelectorAll('button, [role="button"], a, span, div');
      for (const btn of allButtons) {
        const text = btn.textContent?.trim();
        if (text && dismissTexts.some(t => text === t || text.startsWith(t))) {
          try {
            const rect = btn.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0 && rect.width < 400) {
              btn.click(); count++;
            }
          } catch {}
        }
      }
      document.querySelectorAll('[class*="modal-mask"], [class*="drawer-mask"]').forEach(el => {
        el.style.display = 'none'; count++;
      });
      return count;
    });
    if (closed === 0) break;
  }
  await page.keyboard.press('Escape').catch(() => {});
  await sleep(300, 500);
}
