import { launchBrowser, closeBrowser, sleep, waitForStable, getAccountDir, getScreenshotDir } from './browser.js';
import { homedir } from 'os';
import { join } from 'path';
import { mkdirSync, rmSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'fs';

const MP_HOME = 'https://baijiahao.baidu.com/builder/rc/edit';
const LOGIN_URL = 'https://baijiahao.baidu.com/builder/rc/edit';
const DASHBOARD_URL = 'https://baijiahao.baidu.com/builder/rc/dashboard';
const ACCOUNTS_BASE = join(homedir(), '.baijiahao-ops', 'accounts');

/**
 * 导航到百家号后台并等待重定向完成。
 */
async function navigateAndSettle(page) {
  await page.goto(MP_HOME, { waitUntil: 'domcontentloaded', timeout: 30000 });

  try {
    await page.waitForURL((url) => {
      const s = url.toString();
      // 登录后会到 dashboard 或编辑页；未登录会跳转到 passport
      return s.includes('dashboard') || s.includes('edit') || s.includes('passport.baidu.com') || s.includes('login');
    }, { timeout: 15000 });
  } catch {}

  await sleep(1000, 2000);
}

function isOnLoginPage(url) {
  return url.includes('passport.baidu.com') || url.includes('login') || url.includes('passport');
}

function isOnDashboard(url) {
  return url.includes('baijiahao.baidu.com') && !isOnLoginPage(url);
}

function accountLabel(opts) {
  return opts.account || 'default';
}

/**
 * 检测指定账号是否已登录。
 */
export async function checkLogin(opts = {}) {
  const { context, page } = await launchBrowser(opts);
  try {
    await navigateAndSettle(page);
    const url = page.url();

    if (isOnLoginPage(url)) {
      return { logged_in: false, account: accountLabel(opts), message: '未登录，请执行 auth login 扫码登录' };
    }

    if (isOnDashboard(url)) {
      const userInfo = await extractUserInfo(page);
      return { logged_in: true, account: accountLabel(opts), ...userInfo };
    }

    // 如果页面能找到百家号后台元素，也认为已登录
    const hasDashboard = await page.$('[class*="dashboard"], [class*="content-list"], a[href*="dashboard"], a[href*="edit"]');
    if (hasDashboard) {
      const userInfo = await extractUserInfo(page);
      return { logged_in: true, account: accountLabel(opts), ...userInfo };
    }

    return { logged_in: false, account: accountLabel(opts), message: '未登录，请执行 auth login 扫码登录' };
  } finally {
    await closeBrowser(context);
  }
}

/**
 * 扫码登录流程。
 * 百家号使用百度账号体系，登录页面会有二维码供百度APP扫码。
 */
export async function doLogin(opts = {}) {
  const { context, page } = await launchBrowser({ ...opts, headless: false });
  const screenshotDir = getScreenshotDir(opts.account);
  try {
    await navigateAndSettle(page);
    const url = page.url();

    if (isOnDashboard(url)) {
      const userInfo = await extractUserInfo(page);
      return { logged_in: true, account: accountLabel(opts), message: '已登录，无需重复登录', ...userInfo };
    }

    // 未登录，跳转到登录页
    if (!isOnLoginPage(url)) {
      await page.goto('https://passport.baidu.com/v2/?login&u=' + encodeURIComponent(DASHBOARD_URL), {
        waitUntil: 'load',
        timeout: 30000,
      });
    }

    await waitForStable(page);
    await sleep(1000, 2000);

    // 尝试切换到二维码登录方式
    try {
      const qrTab = page.locator('text=二维码登录, text=扫码登录, [class*="qrcode"], #qrcode, .qrcode-login-tab, .pass-qrcode-tab').first();
      await qrTab.click({ timeout: 5000 }).catch(() => {});
    } catch {}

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
          : '请使用百度 APP 扫描二维码登录百家号',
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
        // 登录成功后会跳转回百家号
        await page.waitForURL(
          (u) => {
            const s = u.toString();
            return s.includes('baijiahao.baidu.com') && !s.includes('passport');
          },
          { timeout: QR_REFRESH_MS }
        );
        loggedIn = true;
        break;
      } catch {
        if (attempt < MAX_ATTEMPTS) {
          // 尝试刷新二维码
          await page.reload({ waitUntil: 'load', timeout: 15000 }).catch(() => {});
        }
      }
    }

    if (!loggedIn) {
      throw new Error('登录超时（5 分钟内未完成扫码）');
    }

    await waitForStable(page);
    await sleep(1000, 2000);

    const userInfo = await extractUserInfo(page);
    saveAccountMeta(opts.account, userInfo);

    return {
      logged_in: true,
      account: accountLabel(opts),
      message: '登录成功，会话已保存',
      ...userInfo,
    };
  } finally {
    await closeBrowser(context);
  }
}

/**
 * 清除指定账号的登录缓存。
 */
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

/**
 * 列出所有已保存的账号。
 */
export async function listAccounts() {
  if (!existsSync(ACCOUNTS_BASE)) {
    return { accounts: [], count: 0 };
  }

  const dirs = readdirSync(ACCOUNTS_BASE, { withFileTypes: true })
    .filter(d => d.isDirectory())
    .map(d => d.name);

  const accounts = dirs.map(name => {
    const metaPath = join(ACCOUNTS_BASE, name, 'meta.json');
    let meta = {};
    if (existsSync(metaPath)) {
      try {
        meta = JSON.parse(readFileSync(metaPath, 'utf-8'));
      } catch {}
    }
    const hasBrowserData = existsSync(join(ACCOUNTS_BASE, name, 'browser-data'));
    return {
      account: name,
      has_session: hasBrowserData,
      ...meta,
    };
  });

  return { accounts, count: accounts.length };
}

// ── 内部工具函数 ──

function saveAccountMeta(account, userInfo) {
  try {
    const dir = getAccountDir(account);
    mkdirSync(dir, { recursive: true });
    const metaPath = join(dir, 'meta.json');
    const meta = {
      username: userInfo.username || '',
      avatar: userInfo.avatar || '',
      userId: userInfo.userId || '',
      profileUrl: userInfo.profileUrl || '',
      lastLogin: new Date().toISOString(),
    };
    writeFileSync(metaPath, JSON.stringify(meta, null, 2));
  } catch {}
}

async function captureQrCode(page, screenshotDir) {
  mkdirSync(screenshotDir, { recursive: true });
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filePath = join(screenshotDir, `qrcode-${timestamp}.png`);

  try {
    // 百度登录页二维码区域
    const qrEl = await page.$(
      '#qrcode, [class*="qrcode"], [class*="qr-code"], [class*="qr_code"], ' +
      '[class*="passport-login-qrcode"], [id*="qrcode"]'
    );

    if (qrEl) {
      await qrEl.screenshot({ path: filePath });
    } else {
      const loginPanel = await page.$(
        '[class*="login"], [class*="passport"], #passport-login, main, #app, body'
      );
      if (loginPanel) {
        await loginPanel.screenshot({ path: filePath });
      } else {
        await page.screenshot({ path: filePath });
      }
    }
  } catch {
    await page.screenshot({ path: filePath });
  }

  return filePath;
}

async function extractUserInfo(page) {
  await sleep(500, 1000);
  try {
    // 百家号后台用户信息通常在侧边栏或顶栏
    const info = await page.evaluate(() => {
      const nameEl = document.querySelector('[class*="user-name"], [class*="username"], [class*="nickname"], .header-user-name, [class*="avatar"] + span');
      const username = nameEl?.textContent?.trim() || '';

      const avatarEl = document.querySelector('[class*="avatar"] img, .header-avatar img, [class*="user-avatar"]');
      const avatar = avatarEl?.src || '';

      return { username, avatar, userId: '', profileUrl: '', url: window.location.href };
    });
    return info;
  } catch {
    return { username: '', avatar: '', userId: '', profileUrl: '', url: page.url() };
  }
}
