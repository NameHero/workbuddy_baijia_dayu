/**
 * 深度分析头条号定时发布功能 v2
 * 先填写标题和正文，再点击定时发布，完整模拟发布流程
 */
import { launchBrowser, closeBrowser, sleep, waitForStable, dismissOverlays } from './browser.js';
import { ensureLoggedIn } from './auth-guard.js';

async function analyze() {
  const { context, page } = await launchBrowser({ headless: false });
  try {
    await ensureLoggedIn(page);
    process.stderr.write('[info] 已登录\n');

    await page.goto('https://mp.toutiao.com/profile_v4/graphic/publish', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForStable(page);
    await sleep(2000, 3000);
    await dismissOverlays(page);

    // 先填写标题
    const titleSelector = 'textarea[placeholder*="标题"], input[placeholder*="标题"]';
    await page.waitForSelector(titleSelector, { timeout: 15000 });
    await sleep(500, 800);
    await page.click(titleSelector, { force: true });
    await page.keyboard.type('测试文章标题，定时发布功能验证', { delay: 30 });
    await sleep(500, 800);

    // 填写正文
    const editorSelector = '[contenteditable="true"]';
    await page.waitForSelector(editorSelector, { timeout: 15000 });
    await sleep(300, 500);
    await page.click(editorSelector, { force: true });
    await page.keyboard.type('这是一篇用于测试定时发布功能的文章内容。', { delay: 20 });
    await sleep(800, 1000);

    // 截图 - 填写内容后
    await page.screenshot({ path: '/tmp/toutiao-content-filled.png', fullPage: true });

    // 检查"定时发布"按钮状态
    const btnState = await page.evaluate(() => {
      const btns = document.querySelectorAll('button');
      for (const btn of btns) {
        if (btn.textContent?.trim() === '定时发布') {
          return {
            disabled: btn.disabled,
            class: btn.className,
            rect: JSON.stringify(btn.getBoundingClientRect()),
            ariaDisabled: btn.getAttribute('aria-disabled'),
            dataset: Object.keys(btn.dataset || {}),
            parentHTML: btn.parentElement?.innerHTML?.slice(0, 500),
          };
        }
      }
      return null;
    });
    process.stderr.write(`定时发布按钮状态: ${JSON.stringify(btnState, null, 2)}\n`);

    // 直接点击定时发布 - 使用非 force 模式
    const scheduleBtn = page.locator('button:has-text("定时发布")').first();
    await scheduleBtn.scrollIntoViewIfNeeded();
    await sleep(500, 800);
    try {
      await scheduleBtn.click({ timeout: 10000 });
      process.stderr.write('[info] 使用非force模式点击成功\n');
    } catch (e) {
      process.stderr.write(`[warn] 非force模式点击失败: ${e.message}，尝试force模式\n`);
      await scheduleBtn.click({ force: true, timeout: 10000 });
    }
    await sleep(5000, 6000);

    // 截图 - 点击后
    await page.screenshot({ path: '/tmp/toutiao-after-click2.png', fullPage: true });

    // 深入扫描整个页面
    const scan2 = await page.evaluate(() => {
      // 1. 扫描所有可见元素的class，找byte-select
      const allSelects = [];
      document.querySelectorAll('[class*="select"]').forEach(el => {
        if (el.offsetParent !== null) {
          allSelects.push({
            class: el.className?.slice(0, 80),
            text: el.textContent?.trim()?.slice(0, 50),
            rect: JSON.stringify(el.getBoundingClientRect()),
          });
        }
      });

      // 2. 扫描页面上所有可能的新增元素
      const bodyHTML = document.body.innerHTML;
      const hasTiming = bodyHTML.includes('定时') || bodyHTML.includes('timing') || bodyHTML.includes('schedule');
      
      // 3. 检查页面可见区域的新变化 - 比较点击前后的差异
      const allElements = [];
      document.querySelectorAll('body > :not(script):not(style)').forEach(el => {
        const html = el.innerHTML?.slice(0, 100);
        if (html?.includes('定时') || html?.includes('日期') || html?.includes('选择') || html?.includes('picker')) {
          allElements.push({
            tag: el.tagName,
            class: el.className?.slice(0, 80),
            html: html?.slice(0, 500),
            visible: el.offsetParent !== null,
          });
        }
      });

      // 4. 检查页面的所有层级，是否有隐藏的组件
      const allDivs = document.querySelectorAll('div');
      const timingDivs = [];
      for (const div of allDivs) {
        const t = div.textContent?.trim();
        if ((t?.includes('日') || t?.includes('时') || t?.includes('分')) && t.length < 30 && t.length > 0) {
          if (div.offsetParent !== null || div.style.display !== 'none') {
            timingDivs.push({
              text: t,
              class: div.className?.slice(0, 60),
              visible: div.offsetParent !== null,
              style_display: div.style.display,
            });
          }
        }
      }

      return { allSelects, hasTiming, allElements, timingDivs };
    });

    process.stderr.write(`\n===== v2扫描结果 =====\n`);
    process.stderr.write(`select元素: ${JSON.stringify(scan2.allSelects, null, 2)}\n`);
    process.stderr.write(`hasTiming: ${scan2.hasTiming}\n`);
    process.stderr.write(`定时相关元素: ${JSON.stringify(scan2.allElements, null, 2)}\n`);
    process.stderr.write(`时间div: ${JSON.stringify(scan2.timingDivs, null, 2)}\n`);

    // 尝试等待更多时间，看看是否有延迟加载
    await sleep(5000, 6000);
    
    const finalScan = await page.evaluate(() => {
      // 检查body的最后一个子节点（新添加的内容通常在这里）
      const lastChild = document.body.lastElementChild;
      if (lastChild && (lastChild.innerHTML?.includes('定时') || lastChild.innerHTML?.includes('picker'))) {
        return {
          lastChildClass: lastChild.className?.slice(0, 100),
          lastChildHTML: lastChild.innerHTML?.slice(0, 1000),
        };
      }
      
      // 检查是否有带 timing-picker 类的元素
      const pickers = document.querySelectorAll('[class*="timing"], [class*="picker"], [class*="date"]');
      return {
        pickerCount: pickers.length,
        pickers: Array.from(pickers).map(p => ({
          class: p.className?.slice(0, 80),
          visible: p.offsetParent !== null,
          text: p.textContent?.trim()?.slice(0, 50),
        })),
      };
    });
    process.stderr.write(`最终扫描: ${JSON.stringify(finalScan, null, 2)}\n`);

    // 尝试按 Escape 看看
    await page.keyboard.press('Escape');
    await sleep(1000, 1500);
    const afterEscape = await page.evaluate(() => {
      const btns = document.querySelectorAll('button');
      for (const btn of btns) {
        if (btn.textContent?.trim() === '预览并发布') {
          return { text: btn.textContent?.trim(), disabled: btn.disabled, class: btn.className };
        }
      }
      return null;
    });
    process.stderr.write(`预览并发布按钮: ${JSON.stringify(afterEscape)}\n`);

    process.stderr.write('[info] 分析完成\n');
  } finally {
    await closeBrowser(context);
  }
}

analyze().catch(e => {
  process.stderr.write(`错误: ${e.message}\n`);
  process.exit(1);
});
