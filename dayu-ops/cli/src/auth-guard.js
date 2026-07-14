export async function ensureLoggedIn(page) {
  const url = page.url();

  // 如果已经在 dashboard 或内容页，说明已登录
  if (url.includes('/dashboard') || url.includes('/content/article')) {
    return;
  }

  // 如果在登录页或 sso 页，说明 cookie 失效
  if (url.includes('/login') || url.includes('/auth') || url.includes('sso')) {
    throw new Error('Cookie 已失效，请重新执行 auth login 扫码登录');
  }

  // 其他情况，等一下看页面是否跳转到 dashboard
  try {
    await page.waitForURL(
      (u) => {
        const s = u.toString();
        return s.includes('/dashboard') || s.includes('/content/article') || s.includes('/login') || s.includes('sso');
      },
      { timeout: 5000 }
    );
    const finalUrl = page.url();
    if (finalUrl.includes('/login') || finalUrl.includes('/auth') || finalUrl.includes('sso')) {
      throw new Error('Cookie 已失效，请重新执行 auth login 扫码登录');
    }
  } catch (err) {
    if (err.message.includes('Cookie')) throw err;
    // timeout 时忽略，继续操作
  }
}
