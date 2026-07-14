import { sleep } from './browser.js';

const MP_HOME = 'https://baijiahao.baidu.com/builder/rc/edit';
const LOGIN_DOMAIN = 'passport.baidu.com';

/**
 * 确保当前页面已登录百家号。
 * 等待完整重定向链后再判断。
 */
export async function ensureLoggedIn(page) {
  await page.goto(MP_HOME, { waitUntil: 'domcontentloaded', timeout: 30000 });
  
  // 等待重定向完成
  try {
    await page.waitForURL((url) => {
      const s = url.toString();
      return s.includes('baijiahao.baidu.com') || s.includes(LOGIN_DOMAIN) || s.includes('login');
    }, { timeout: 15000 });
  } catch {}
  
  await sleep(1000, 2000);
  
  const url = page.url();
  console.error('[debug] ensureLoggedIn: 当前 URL =', url);
  if (url.includes(LOGIN_DOMAIN) || url.includes('login') || (url.includes('passport'))) {
    throw new Error('未登录百家号，请先执行: baijiahao-ops auth login');
  }

  // 确保最终在百家号域名下
  if (!url.includes('baijiahao.baidu.com')) {
    throw new Error('未能进入百家号后台，请先执行: baijiahao-ops auth login');
  }
}
