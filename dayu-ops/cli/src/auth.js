import { launchBrowser, closeBrowser, sleep, waitForStable, getAccountDir, getScreenshotDir } from './browser.js';
import { homedir } from 'os';
import { join } from 'path';
import { mkdirSync, rmSync, existsSync, readdirSync } from 'fs';

const MP_HOME = 'https://mp.dayu.com/';
const ACCOUNTS_BASE = join(homedir(), '.dayu-ops', 'accounts');

async function navigateAndSettle(page) {
  await page.goto(MP_HOME, { waitUntil: 'domcontentloaded', timeout: 30000 });
  try {
    await page.waitForURL((url) => {
      const s = url.toString();
      return s.includes('/dashboard') || s.includes('/login') || s.includes('/auth');
    }, { timeout: 15000 });
  } catch {}
}

function isOnLoginPage(url) {
  return url.includes('/login') || url.includes('/auth') || url.includes('sso');
}

function isOnDashboard(url) {
  return url.includes('/dashboard') && !url.includes('/login');
}

function accountLabel(opts) {
  return opts.account || 'default';
}

export async function checkLogin(opts = {}) {
  const { browser, context, page } = await launchBrowser(opts);
  try {
    await navigateAndSettle(page);
    const url = page.url();

    if (isOnLoginPage(url)) {
      return { logged_in: false, account: accountLabel(opts), message: '未登录，请执行 auth login 扫码登录' };
    }

    if (isOnDashboard(url)) {
      return { logged_in: true, account: accountLabel(opts), url };
    }

    const hasDashboard = await page.$('[class*="sidebar"], [class*="nav"], a[href*="content"]');
    if (hasDashboard) {
      return { logged_in: true, account: accountLabel(opts), url: page.url() };
    }

    return { logged_in: false, account: accountLabel(opts), message: '未登录，请执行 auth login 扫码登录' };
  } finally {
    await closeBrowser(browser, context, opts);
  }
}

export async function doLogin(opts = {}) {
  const { browser, context, page } = await launchBrowser({ ...opts, headless: false });
  const screenshotDir = getScreenshotDir(opts.account);
  try {
    await navigateAndSettle(page);
    const url = page.url();

    if (isOnDashboard(url)) {
      return { logged_in: true, account: accountLabel(opts), message: '已登录，无需重复登录', url };
    }

    if (!isOnLoginPage(url)) {
      await page.goto('https://mp.dayu.com/', { waitUntil: 'load', timeout: 30000 });
    }

    const QR_REFRESH_MS = 50000;
    const MAX_ATTEMPTS = 6;
    let loggedIn = false;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      await waitForStable(page);
      await sleep(1000, 2000);

      const qrScreenshot = await captureQrCode(page, screenshotDir);
      const isRefresh = attempt > 1;
      console.log(JSON.stringify({
        status: 'waiting_for_scan',
        account: accountLabel(opts),
        message: isRefresh
          ? `二维码已刷新（第 ${attempt} 次），请重新扫码`
          : '请使用 UC/淘宝 APP 扫描二维码登录',
        qr_screenshot: qrScreenshot,
        attempt,
        max_attempts: MAX_ATTEMPTS,
      }));

      if (attempt === 1) {
        console.error(`[${accountLabel(opts)}] 请扫描二维码登录（二维码每 50 秒自动刷新，最长等待 5 分钟）...`);
      } else {
        console.error(`[${accountLabel(opts)}] 二维码已刷新（第 ${attempt}/${MAX_ATTEMPTS} 次），请重新扫码...`);
      }

      try {
        await page.waitForURL(
          (u) => {
            const s = u.toString();
            return s.includes('/dashboard') && !s.includes('/login');
          },
          { timeout: QR_REFRESH_MS }
        );
        loggedIn = true;
        break;
      } catch {
        if (attempt < MAX_ATTEMPTS) {
          await page.reload({ waitUntil: 'load', timeout: 15000 }).catch(() => {});
        }
      }
    }

    if (!loggedIn) {
      throw new Error('登录超时（5 分钟内未完成扫码）');
    }

    await waitForStable(page);
    await sleep(1000, 2000);

    return {
      logged_in: true,
      account: accountLabel(opts),
      message: '登录成功，会话已保存',
      url: page.url(),
    };
  } finally {
    await closeBrowser(browser, context, opts);
  }
}

export async function doLogout(opts = {}) {
  const accountDir = getAccountDir(opts.account);
  const cleared = [];

  if (existsSync(accountDir)) {
    rmSync(accountDir, { recursive: true, force: true });
    cleared.push(accountLabel(opts));
  }

  return {
    success: true,
    account: accountLabel(opts),
    message: `已清除账号 [${accountLabel(opts)}] 的登录缓存`,
    cleared,
  };
}

export async function listAccounts() {
  if (!existsSync(ACCOUNTS_BASE)) {
    return { accounts: [], count: 0 };
  }

  const dirs = readdirSync(ACCOUNTS_BASE, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);

  const accounts = dirs.map(name => {
    const hasSession = existsSync(join(ACCOUNTS_BASE, name, 'cookies.json'));
    return { account: name, has_session: hasSession };
  });

  return { accounts, count: accounts.length };
}

async function captureQrCode(page, screenshotDir) {
  mkdirSync(screenshotDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = join(screenshotDir, `qrcode-${timestamp}.png`);

  try {
    const qrEl = await page.$('[class*="qrcode"], [class*="qr-code"], [class*="scan"]');
    if (qrEl) {
      await qrEl.screenshot({ path: filePath });
    } else {
      await page.screenshot({ path: filePath });
    }
  } catch {
    await page.screenshot({ path: filePath });
  }

  return filePath;
}
