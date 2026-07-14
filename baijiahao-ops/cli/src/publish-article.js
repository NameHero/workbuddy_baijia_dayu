import { readFileSync, writeFileSync, unlinkSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { marked } from 'marked';
import { launchBrowser, closeBrowser, sleep, waitForStable, dismissOverlays } from './browser.js';
import { ensureLoggedIn } from './auth-guard.js';

const EDIT_URL = 'https://baijiahao.baidu.com/builder/rc/edit';
const DASHBOARD_URL = 'https://baijiahao.baidu.com/builder/rc/dashboard';
const TITLE_MAX_LEN = 30;

/**
 * 发布图文文章到百家号。
 *
 * 参数:
 *   --title          文章标题（必填，2~30字）
 *   --content        正文文本
 *   --content-file   从文件读取正文（.md 自动识别 Markdown）
 *   --format         格式: text / markdown（默认 markdown）
 *   --cover          封面图片路径
 *   --draft          存为草稿而非直接发布
 *   --schedule       定时发布时间（ISO格式，如 2026-05-18T23:59:00）
 *   --original       勾选"声明原创"
 *   --category       文章分类（如"科技/互联网"）
 *   --strip-title    从正文中去除与标题匹配的行（避免标题重复）
 *   --keep-open      执行完后不关闭浏览器，等待用户按回车确认
 */
export async function publishArticle(opts) {
  const { context, page } = await launchBrowser(opts);
  try {
    await ensureLoggedIn(page);

    // 导航到文章编辑页
    await page.goto(EDIT_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await sleep(5000, 8000); // 百家号编辑器加载较慢
    await dismissOverlays(page);
    await sleep(2000, 3000);

    // ── 标题 ──
    let title = opts.title;
    if (title.length > TITLE_MAX_LEN) {
      title = title.slice(0, TITLE_MAX_LEN);
      process.stderr.write(`[warn] 标题超过 ${TITLE_MAX_LEN} 字限制，已自动截断为：${title}\n`);
    }

    // 百家号标题区域是 contenteditable div（Lexical 编辑器），不是 input
    // 通过 data-testid="news-title-input" 定位，内部 contenteditable="true" 是实际输入区
    let titleFilled = false;

    // 方式1：使用键盘输入（最可靠，Lexical 编辑器需要真实键盘事件才能更新状态）
    try {
      const titleBox = page.locator('[data-testid="news-title-input"] [contenteditable="true"]').first();
      await titleBox.click({ timeout: 10000 });
      await sleep(500, 800);
      await page.keyboard.press('Control+a');
      await sleep(300, 500);
      await page.keyboard.press('Delete');
      await sleep(300, 500);
      await page.keyboard.type(title, { delay: 50 + Math.random() * 50 });
      titleFilled = true;
      process.stderr.write('[info] 标题已填入（键盘输入）\n');
    } catch {}

    if (!titleFilled) {
      // 方式2：使用 evaluate 直接设置 innerHTML（备选）
      try {
        await page.evaluate((text) => {
          const el = document.querySelector('[data-testid="news-title-input"] [contenteditable="true"]');
          if (el) {
            el.focus();
            el.innerHTML = `<p dir="auto">${text}</p>`;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            return true;
          }
          return false;
        }, title);
        titleFilled = true;
        process.stderr.write('[info] 标题已填入（evaluate 直接设置）\n');
      } catch {}
    }

    if (!titleFilled) {
      throw new Error('未找到标题输入框，请检查百家号编辑器页面结构是否变更');
    }

    await sleep(500, 1000);

    // ── 正文 ──
    let content = opts.content || '';
    if (opts.contentFile) {
      content = readFileSync(opts.contentFile, 'utf-8');
    }
    content = content.replace(/\\n/g, '\n');

    // 从正文中去除与标题匹配的行（避免标题重复）
    if (opts.stripTitle && title && content) {
      const titlePatterns = [
        new RegExp(`^#?\\s*${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\n]*`, 'm'),
        new RegExp(`^\\s*${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\n]*`, 'm'),
      ];
      for (const pattern of titlePatterns) {
        if (pattern.test(content)) {
          content = content.replace(pattern, '').trimStart();
          process.stderr.write(`[info] 已从正文中去除标题行: ${title}\n`);
          break;
        }
      }
    }

    if (content) {
      await dismissOverlays(page);

      // 百家号正文使用 UEditor，通过 window.editor.setContent() 设置内容最可靠
      // 编辑器可能加载较慢，先等待 window.editor 就绪
      let contentSet = false;
      try {
        process.stderr.write('[info] 等待 UEditor (window.editor) 就绪...\n');
        await page.waitForFunction(() => window.editor && typeof window.editor.setContent === 'function', { timeout: 30000 });
        const html = marked.parse(content, { breaks: true, gfm: true });
        await page.evaluate((htmlContent) => {
          if (window.editor && window.editor.setContent) {
            window.editor.setContent(htmlContent);
          }
        }, html);
        contentSet = true;
        process.stderr.write('[info] 正文已通过 window.editor.setContent() 设置\n');
      } catch (e) {
        process.stderr.write(`[warn] window.editor.setContent() 失败: ${e.message}，尝试备选方案\n`);
      }

      // 备选方案：通过 contenteditable 粘贴或输入
      if (!contentSet) {
        const editorSelectors = [
          '[class*="FeEditorApp"] [contenteditable="true"]',
          '[class*="ueditor"] [contenteditable]',
          '#ueditor_0',
          '.edui-body-container',
          '[contenteditable="true"]',
        ];

        for (const sel of editorSelectors) {
          try {
            const el = await page.$(sel);
            if (el) {
              const visible = await el.isVisible().catch(() => false);
              if (visible) {
                const allEditors = await page.$$(sel);
                const target = allEditors.length > 1 ? allEditors[allEditors.length - 1] : allEditors[0];
                await target.click({ force: true });
                await sleep(300, 500);

                if (opts.format === 'markdown' || opts.contentFile?.match(/\.md$/i)) {
                  await pasteMarkdownAsRichText(page, content, sel);
                  process.stderr.write('[info] 正文已通过 Markdown 富文本粘贴\n');
                } else {
                  await typePlainText(page, content);
                  process.stderr.write('[info] 正文已通过纯文本逐字输入\n');
                }
                contentSet = true;
                break;
              }
            }
          } catch {}
        }
      }

      if (!contentSet) {
        throw new Error('未找到正文编辑器，请检查百家号编辑器页面结构');
      }
    }

    await sleep(500, 1000);

    // ── 封面图 ──
    if (opts.cover) {
      await setCover(page, opts.cover);
      await sleep(500, 1000);
    }

    // ── 原创声明 ──
    if (opts.original) {
      await clickCheckbox(page, '原创', '声明原创');
      await sleep(300, 500);
    }

    // ── 分类（如需） ──
    if (opts.category) {
      await setCategory(page, opts.category);
      await sleep(300, 500);
    }

    // ── 发布 / 草稿 ──
    await dismissOverlays(page);

    if (opts.draft) {
      await saveDraft(page);
      if (opts.keepOpen) {
        process.stderr.write('[info] 浏览器保持打开，按回车关闭...\n');
        await waitForUserInput();
      }
      return {
        success: true,
        action: 'draft_saved',
        title,
        url: page.url(),
      };
    }

    if (opts.schedule) {
      // 检查是否已设置封面（百家号要求必须先设置封面才能定时发布）
      if (!opts.cover) {
        throw new Error('百家号定时发布必须先设置封面。请使用 --cover 参数提供封面图片路径。');
      }
      try {
        await schedulePublish(page, opts.schedule);
        if (opts.keepOpen) {
          process.stderr.write('[info] 浏览器保持打开，按回车关闭...\n');
          await waitForUserInput();
        }
        return {
          success: true,
          action: 'scheduled',
          title,
          scheduleTime: opts.schedule,
          url: page.url(),
        };
      } catch (scheduleErr) {
        process.stderr.write(`[error] 定时发布失败: ${scheduleErr.message}\n`);
        process.stderr.write('[info] 降级为保存草稿...\n');
        await saveDraft(page);
        if (opts.keepOpen) {
          process.stderr.write('[info] 浏览器保持打开，按回车关闭...\n');
          await waitForUserInput();
        }
        return {
          success: true,
          action: 'draft',
          title,
          message: `定时发布失败(${scheduleErr.message})，已保存为草稿`,
          url: page.url(),
        };
      }
    }

    // 点击"发布"按钮（立即发布）
    await dismissOverlays(page);

    // 截图：发布前状态
    const preScreenshot = '/tmp/bjh-publish-before.png';
    try { await page.screenshot({ path: preScreenshot, fullPage: false }); process.stderr.write(`[debug] 截图已保存: ${preScreenshot}\n`); } catch (e) { process.stderr.write(`[debug] 截图失败: ${e.message}\n`); }

    // 策略：百家号"发布"按钮被遮罩层拦截点击。
    // 方案1：Playwright dispatchEvent（直接派发 click 事件，绕过指针拦截）
    // 方案2：evaluate 内直接获取 DOM 元素派发事件
    let publishClicked = false;

    // 方案1：Playwright dispatchEvent（推荐：Playwright 会正确处理事件传播）
    try {
      const publishBtn = page.locator('button.cheetah-btn-primary:has-text("发布")');
      if (await publishBtn.count() > 0) {
        await publishBtn.first().dispatchEvent('click');
        publishClicked = true;
        process.stderr.write('[info] 已点击"发布"按钮（Playwright dispatchEvent）\n');
      }
    } catch (e) {
      process.stderr.write(`[warn] dispatchEvent 失败: ${e.message}，尝试其他方式\n`);
    }

    // 方案2：evaluate 内直接操作 DOM
    if (!publishClicked) {
      try {
        const clicked = await page.evaluate(() => {
          const buttons = Array.from(document.querySelectorAll('button'));
          for (const btn of buttons) {
            const text = btn.textContent?.trim() || '';
            if (text === '发布') {
              const rect = btn.getBoundingClientRect();
              const x = rect.left + rect.width / 2;
              const y = rect.top + rect.height / 2;
              
              // 派发完整事件序列
              const eventTypes = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
              for (const type of eventTypes) {
                const evt = new MouseEvent(type, {
                  bubbles: true,
                  cancelable: true,
                  clientX: x,
                  clientY: y,
                  button: 0,
                  view: window,
                });
                btn.dispatchEvent(evt);
              }
              return true;
            }
          }
          return false;
        });

        publishClicked = clicked;
        if (clicked) {
          process.stderr.write('[info] 已点击"发布"按钮（evaluate dispatchEvent）\n');
        } else {
          process.stderr.write('[warn] evaluate 未找到 "发布" 按钮\n');
        }
      } catch (e) {
        process.stderr.write(`[warn] evaluate dispatchEvent 失败: ${e.message}\n`);
      }
    }

    // 兜底
    if (!publishClicked) {
      try {
        const fallbackBtn = page.locator('button:has-text("发布")').last();
        await fallbackBtn.scrollIntoViewIfNeeded().catch(() => {});
        await sleep(300, 500);
        await fallbackBtn.click({ force: true, timeout: 10000 });
        publishClicked = true;
        process.stderr.write('[info] 已点击"发布"按钮（locator 兜底）\n');
      } catch (e) {
        process.stderr.write(`[error] 所有点击方案均失败: ${e.message}\n`);
      }
    }

    process.stderr.write('[info] 等待弹窗/跳转...\n');
    await sleep(3000, 4000);

    // 截图：发布后弹窗状态
    const afterClickScreenshot = '/tmp/bjh-publish-after-click.png';
    try { await page.screenshot({ path: afterClickScreenshot, fullPage: false }); process.stderr.write(`[debug] 截图已保存: ${afterClickScreenshot}\n`); } catch (e) { process.stderr.write(`[debug] 截图失败: ${e.message}\n`); }

    // 检查是否有确认弹窗（百家号发布通常需要二次确认）
    // 策略：在弹窗内查找确认按钮，而不是全局搜索
    const modalConfirmBtn = page.locator('[class*="modal"], [class*="dialog"], [class*="popup"]').last().locator('button:has-text("确定"), button:has-text("确认发表"), button:has-text("发布")').first();
    try {
      const modalCount = await modalConfirmBtn.count();
      if (modalCount > 0 && await modalConfirmBtn.isVisible().catch(() => false)) {
        await modalConfirmBtn.scrollIntoViewIfNeeded().catch(() => {});
        await sleep(300, 500);
        await modalConfirmBtn.click({ timeout: 8000 });
        process.stderr.write('[info] 已点击弹窗确认按钮\n');
      } else {
        // 全局搜索确认弹窗（更宽松）
        const globalConfirmBtns = page.locator('button:has-text("确定"), button:has-text("确认"), button:has-text("好的")');
        for (let i = 0; i < await globalConfirmBtns.count(); i++) {
          const btn = globalConfirmBtns.nth(i);
          if (await btn.isVisible().catch(() => false)) {
            await btn.scrollIntoViewIfNeeded().catch(() => {});
            await sleep(200, 400);
            await btn.click({ timeout: 8000 });
            process.stderr.write('[info] 已点击全局确认弹窗按钮\n');
            break;
          }
        }
      }
    } catch (e) {
      process.stderr.write(`[warn] 弹窗确认点击失败: ${e.message}\n`);
    }

    await sleep(3000, 5000);
    await waitForStable(page);

    // 截图：发布后最终状态
    const finalScreenshot = '/tmp/bjh-publish-final.png';
    try { await page.screenshot({ path: finalScreenshot, fullPage: false }); process.stderr.write(`[debug] 截图已保存: ${finalScreenshot}\n`); } catch (e) { process.stderr.write(`[debug] 截图失败: ${e.message}\n`); }

    // ── 验证发布成功：URL 必须跳离编辑页 ──
    const currentUrl = page.url();
    const isSuccess = !currentUrl.includes('/edit?type=news');

    if (!isSuccess) {
      process.stderr.write(`[error] 发布验证失败：URL 未跳转，当前仍在: ${currentUrl}\n`);
      process.stderr.write('[debug] 请查看截图 /tmp/bjh-publish-final.png 确认页面状态\n');
    } else {
      process.stderr.write(`[info] 发布成功，跳转到: ${currentUrl}\n`);
    }

    if (opts.keepOpen) {
      process.stderr.write('[info] 浏览器保持打开，按回车关闭...\n');
      await waitForUserInput();
    }

    return {
      success: isSuccess,
      action: isSuccess ? 'published' : 'publish_failed',
      title,
      url: currentUrl,
    };
  } finally {
    await closeBrowser(context);
  }
}

// ── 内部函数 ──

function waitForUserInput() {
  return new Promise((resolve) => {
    process.stdin.setRawMode?.(false);
    process.stdin.resume();
    process.stdin.once('data', () => {
      process.stdin.pause();
      resolve();
    });
  });
}

async function saveDraft(page) {
  // 百家号草稿保存方式：点击"存草稿"按钮
  // 保存前强制关闭所有弹窗/教程/遮罩
  for (let i = 0; i < 3; i++) {
    await dismissOverlays(page);
    await sleep(800, 1200);
  }

  try {
    const draftBtn = page.locator('button:has-text("存草稿"), button:has-text("保存草稿"), [class*="draft"] button, a:has-text("存草稿")').first();
    const count = await draftBtn.count();
    if (count > 0) {
      await draftBtn.scrollIntoViewIfNeeded().catch(() => {});
      await sleep(500, 800);

      // 再次确认没有弹窗遮挡
      await dismissOverlays(page);
      await sleep(300, 500);

      await draftBtn.click({ force: true, timeout: 10000 });
      process.stderr.write('[info] 已点击"存草稿"按钮，等待保存完成...\n');

      // 等待保存完成指示：URL 变化或成功提示出现
      let saved = false;
      for (let attempt = 0; attempt < 10; attempt++) {
        await sleep(2000, 3000);

        // 检查 URL 是否变成草稿箱页面
        const url = page.url();
        if (url.includes('/content') || url.includes('draft')) {
          saved = true;
          break;
        }

        // 检查是否有成功提示
        const toastText = await page.evaluate(() => {
          const toasts = document.querySelectorAll('[class*="toast"], [class*="message"], [class*="success"]');
          for (const t of toasts) {
            const text = t.textContent?.trim();
            if (text && (text.includes('保存') || text.includes('成功') || text.includes('草稿'))) return text;
          }
          return null;
        });

        if (toastText) {
          process.stderr.write(`[info] 检测到提示: ${toastText}\n`);
          saved = true;
          break;
        }

        // 检查"存草稿"按钮是否还存在（如果按钮消失可能是页面跳转或保存成功）
        const btnStillThere = await draftBtn.count().catch(() => 0);
        if (btnStillThere === 0) {
          saved = true;
          break;
        }
      }

      if (saved) {
        process.stderr.write('[info] 草稿保存成功\n');
      } else {
        process.stderr.write('[warn] 草稿保存状态不确定，请人工检查\n');
      }
    } else {
      process.stderr.write('[info] 未找到"存草稿"按钮，百家号编辑器已自动保存\n');
    }
  } catch (err) {
    process.stderr.write(`[warn] 草稿保存异常: ${err.message}\n`);
    throw err;
  }
}

async function schedulePublish(page, scheduleTime) {
  process.stderr.write(`[info] 开始设置百家号定时发布，目标时间: ${scheduleTime}\n`);

  // 解析目标时间
  const targetDate = new Date(scheduleTime);
  if (isNaN(targetDate.getTime())) {
    throw new Error(`无效的定时时间格式: ${scheduleTime}，请使用 ISO 格式如 2026-05-18T23:59:00`);
  }
  const year = targetDate.getFullYear();
  const month = targetDate.getMonth() + 1;
  const day = targetDate.getDate();
  const hours = targetDate.getHours();
  const minutes = targetDate.getMinutes();
  process.stderr.write(`[debug] 解析时间: ${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')} ${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}\n`);

  // ── 第一步：清理弹窗，滚动到发布区域 ──
  for (let i = 0; i < 3; i++) {
    await dismissOverlays(page);
    await sleep(500, 1000);
  }

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await sleep(1000, 2000);
  await dismissOverlays(page);
  await sleep(500, 1000);

  // 预清理干扰元素
  await page.evaluate(() => {
    const dialogue = document.querySelector('[class*="dialogueWrap"], [class*="recommend"]');
    if (dialogue) dialogue.style.display = 'none';
    document.querySelectorAll('[class*="mask"], [class*="overlay"]').forEach(el => { el.style.display = 'none'; });
  });
  await sleep(500, 1000);

  // ── 第二步：点击底部的"走时发布/定时发布"按钮，打开弹窗 ──
  let scheduleBtnFound = false;

  // 强制关闭右侧满意度弹窗等干扰元素
  await page.evaluate(() => {
    // 关闭所有可能的右侧面板/弹窗
    document.querySelectorAll('[class*="satisfaction"], [class*="feedback"], [class*="recommend"], [class*="dialogueWrap"]').forEach(el => {
      el.style.display = 'none';
      el.remove();
    });
    // 关闭遮罩层
    document.querySelectorAll('[class*="mask"], [class*="overlay"]').forEach(el => {
      if (el.offsetWidth > 0 && el.offsetHeight > 0 && el.style.display !== 'none') el.style.display = 'none';
    });
  });
  await sleep(800, 1200);

  const scheduleBtnCoords = await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('button'));
    for (const btn of buttons) {
      const text = btn.textContent?.trim() || '';
      if (text === '定时发布' || text === '走时发布') {
        const r = btn.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, text };
      }
    }
    return null;
  });

  if (scheduleBtnCoords) {
    process.stderr.write(`[info] "${scheduleBtnCoords.text}"按钮坐标: (${Math.round(scheduleBtnCoords.x)}, ${Math.round(scheduleBtnCoords.y)})\n`);

    // 先尝试 locator.click（最可靠的方式触发 React 事件）
    try {
      const btn = page.locator(`button:has-text("${scheduleBtnCoords.text}")`).first();
      if (await btn.count() > 0 && await btn.isVisible().catch(() => false)) {
        await btn.scrollIntoViewIfNeeded().catch(() => {});
        await sleep(300, 500);
        await btn.click({ timeout: 8000 });
        process.stderr.write(`[info] 已点击"${scheduleBtnCoords.text}"按钮（locator.click）\n`);
        scheduleBtnFound = true;
      }
    } catch (e) {
      process.stderr.write(`[debug] locator.click 失败: ${e.message}，尝试 mouse.click\n`);
    }

    // 如果 locator 失败，用 mouse.click 兜底
    if (!scheduleBtnFound) {
      await page.mouse.click(scheduleBtnCoords.x, scheduleBtnCoords.y);
      process.stderr.write(`[info] 已点击"${scheduleBtnCoords.text}"按钮（mouse.click）\n`);
      scheduleBtnFound = true;
    }
  }

  if (!scheduleBtnFound) {
    throw new Error('未找到"定时发布"按钮');
  }

  // 等待弹窗出现（给足时间让 React 渲染）
  // 弹窗特征：包含"定时发文"文本、宽度适中(300-800px)、在视口中央区域
  try {
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('*');
      for (const el of all) {
        const t = el.textContent || '';
        const r = el.getBoundingClientRect();
        // 精确匹配弹窗特征：包含"定时发文"、宽高适中、位置在页面中央
        if ((t.includes('定时发文') || t.includes('定时发布'))
            && r.width > 300 && r.width < 800
            && r.height > 150 && r.height < 600
            && r.top > 50 && r.left > 200
            && r.top < window.innerHeight * 0.8) {
          return true;
        }
      }
      return false;
    }, { timeout: 10000 });
    process.stderr.write('[info] 定时发布弹窗已出现\n');
  } catch (e) {
    process.stderr.write(`[warn] 定时发布弹窗未出现（${e.message}），继续尝试探查...\n`);
  }
  await sleep(2000, 3000);
  
  // 调试：截图并输出弹窗 HTML 结构
  try {
    await page.screenshot({ path: 'bjh-modal-debug.png', fullPage: false });
    process.stderr.write('[debug] 弹窗截图已保存: bjh-modal-debug.png\n');
  } catch {}
  
  // 输出弹窗内的文本内容，帮助调试
  const modalText = await page.evaluate(() => {
    const all = document.querySelectorAll('*');
    for (const el of all) {
      const t = el.textContent || '';
      const r = el.getBoundingClientRect();
      // 精确匹配弹窗特征
      if ((t.includes('定时发文') || t.includes('定时发布'))
          && r.width > 300 && r.width < 800
          && r.height > 150 && r.height < 600) {
        return {
          html: el.outerHTML.slice(0, 2000),
          text: el.textContent.trim().slice(0, 500)
        };
      }
    }
    return null;
  });
  if (modalText) {
    process.stderr.write(`[debug] 弹窗内容: ${modalText.text}\n`);
  }

  // 等待日期/时间选择器渲染完成后再探测
  try {
    await page.waitForFunction(() => {
      const all = document.querySelectorAll('*');
      for (const el of all) {
        const t = (el.textContent || '').trim();
        if (t.match(/^\d{1,2}月\d{1,2}日$/) || t.match(/^\d{1,2}点$/) || t.match(/^\d{1,2}分$/)) {
          if (el.getBoundingClientRect().width > 20) return true;
        }
      }
      return false;
    }, { timeout: 10000 });
    process.stderr.write('[info] 日期/时间选择器已渲染\n');
  } catch (e) {
    process.stderr.write(`[warn] 日期/时间选择器未出现: ${e.message}\n`);
  }
  await sleep(1000, 2000);

  // ── 第三步：全面探查弹窗 DOM ──
  const modalProbe = await page.evaluate(() => {
    // 1. 找包含"定时发文"的弹窗元素（精确匹配，避免误匹配 body/html）
    const allElements = document.querySelectorAll('*');
    let modalContainer = null;
    for (const el of allElements) {
      const t = el.textContent || '';
      const r = el.getBoundingClientRect();
      // 弹窗特征：包含"定时发文"、宽高适中(300-800x150-600)、位置在页面中央
      if ((t.includes('定时发文') || t.includes('定时发布'))
          && r.width > 300 && r.width < 800
          && r.height > 150 && r.height < 600
          && r.top > 50 && r.left > 200) {
        modalContainer = el;
        break;
      }
    }

    // 2. 全局搜索所有包含日期/时间文本的元素（不限于弹窗内）
    const dateLikeEls = [];
    const timeLikeEls = [];
    for (const el of allElements) {
      const text = el.textContent?.trim() || '';
      const r = el.getBoundingClientRect();
      // 只关注视口内可见的元素
      if (r.width < 20 || r.height < 15 || r.top < 0 || r.left < 0) continue;

      // 日期格式：X月X日 或 XX月XX日
      if (text.match(/^\d{1,2}月\d{1,2}日$/) || text.match(/^\d{1,2}月\d{1,2}日$/)) {
        dateLikeEls.push({ text, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, tag: el.tagName, class: el.className?.slice(0, 60) });
      }
      // 时间格式：X点 或 X分 或 XX:XX
      if (text.match(/^\d{1,2}点$/) || text.match(/^\d{1,2}分$/) || text.match(/^\d{1,2}:\d{2}$/)) {
        timeLikeEls.push({ text, x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, tag: el.tagName, class: el.className?.slice(0, 60) });
      }
    }

    // 3. 收集弹窗内所有可见文本（用于调试）
    const allVisibleTexts = [];
    for (const el of allElements) {
      const text = el.textContent?.trim() || '';
      const r = el.getBoundingClientRect();
      if (r.width < 10 || r.height < 10 || r.top < 0 || r.left < 0) continue;
      if (text && text.length < 100 && !text.includes('\n')) {
        allVisibleTexts.push({ text, x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) });
      }
    }

    return {
      modalFound: !!modalContainer,
      modalTag: modalContainer?.tagName,
      modalClass: modalContainer?.className?.slice(0, 100),
      dateLikeEls,
      timeLikeEls,
      allVisibleTexts: allVisibleTexts.slice(0, 50), // 只取前50个
    };
  });
  process.stderr.write(`[debug] 弹窗探查: ${JSON.stringify(modalProbe)}\n`);

  // ── 第四步：依次设置三个下拉选择器 ──
  
  // 辅助函数：在页面中查找并点击目标文本元素（支持纯数字匹配）
  // 改进版：优先使用 Playwright locator，支持 Ant Design 组件
  async function clickByText(page, expectedText) {
    // 策略1：使用 Playwright locator 查找（最可靠）
    try {
      // 尝试精确匹配
      let locator = page.locator(`text="${expectedText}"`).first();
      if (await locator.count() > 0 && await locator.isVisible().catch(() => false)) {
        await locator.scrollIntoViewIfNeeded().catch(() => {});
        await sleep(300, 500);
        await locator.click();
        process.stderr.write(`[info] 已点击 "${expectedText}" (locator)\n`);
        return true;
      }
      
      // 尝试包含匹配（限制文本长度避免匹配父元素）
      locator = page.locator(`:has-text("${expectedText}")`).first();
      if (await locator.count() > 0 && await locator.isVisible().catch(() => false)) {
        // 验证文本长度，避免点击到父容器
        const elText = await locator.textContent().catch(() => '') || '';
        if (elText.trim().length <= expectedText.length * 3 + 20) {
          await locator.scrollIntoViewIfNeeded().catch(() => {});
          await sleep(300, 500);
          await locator.click();
          process.stderr.write(`[info] 已点击包含"${expectedText}"的元素 (locator)\n`);
          return true;
        }
        process.stderr.write(`[debug] :has-text 匹配元素文本过长(${elText.trim().length}字符)，跳过\n`);
      }
    } catch (e) {
      process.stderr.write(`[debug] locator 点击失败: ${e.message}\n`);
    }
    
    // 策略2：使用 evaluate 直接操作 DOM（支持 Ant Design 组件）
    let el = await page.evaluate((target) => {
      // 优先查找 Ant Design 组件的元素
      const antSelectors = [
        '.ant-select-item-option',
        '.ant-picker-cell',
        '.ant-picker-cell-inner',
        '[class*="select-item"]',
        '[class*="picker-cell"]',
        'li[role="option"]',
        'div[role="option"]',
      ];
      
      // 先尝试在 Ant Design 元素中查找
      for (const sel of antSelectors) {
        const elements = document.querySelectorAll(sel);
        for (const e of elements) {
          const text = e.textContent?.trim() || '';
          const r = e.getBoundingClientRect();
          if (r.width < 10 || r.height < 10) continue;
          if (text === target || text.includes(target)) {
            return { x: r.left + r.width / 2, y: r.top + r.height / 2, text, tag: e.tagName, class: e.className?.slice(0, 60) };
          }
        }
      }
      
      // 全局搜索所有元素
      const all = document.querySelectorAll('*');
      for (const e of all) {
        const text = e.textContent?.trim() || '';
        const r = e.getBoundingClientRect();
        if (r.width < 10 || r.height < 10) continue;
        if (text === target) {
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, text, tag: e.tagName };
        }
      }
      return null;
    }, expectedText);
    
    // 如果没找到，尝试纯数字匹配（如 "23点" -> 匹配 "23"）
    if (!el) {
      const numOnly = expectedText.replace(/[^0-9]/g, '');
      if (numOnly) {
        el = await page.evaluate((target) => {
          const all = document.querySelectorAll('*');
          const candidates = [];
          for (const e of all) {
            const text = e.textContent?.trim() || '';
            const r = e.getBoundingClientRect();
            if (r.width < 10 || r.height < 10) continue;
            // 只匹配纯数字文本（叶子节点或只有一个文本子节点）
            if (text === target && e.children.length === 0) {
              candidates.push({ x: r.left + r.width / 2, y: r.top + r.height / 2, text, tag: e.tagName, score: 100 });
            } else if (text === target) {
              candidates.push({ x: r.left + r.width / 2, y: r.top + r.height / 2, text, tag: e.tagName, score: 50 });
            }
          }
          candidates.sort((a, b) => b.score - a.score);
          return candidates[0] || null;
        }, numOnly);
      }
    }
    
    if (el) {
      await page.mouse.click(el.x, el.y);
      process.stderr.write(`[info] 已点击 "${el.text}" (${el.tag}) at (${Math.round(el.x)}, ${Math.round(el.y)})\n`);
      return true;
    }
    return false;
  }

  // 辅助函数：从日期选择器的日历面板中选择日期
  async function selectDateFromCalendar(page, targetDateText) {
    // 点击日期触发器打开日历面板
    const clicked = await clickByText(page, targetDateText);
    if (!clicked) {
      process.stderr.write(`[warn] 未找到日期触发器: "${targetDateText}"\n`);
      return false;
    }
    await sleep(1500, 2000);

    // 等待日历面板出现
    try {
      await page.waitForFunction(() => {
        const calendars = document.querySelectorAll('.cheetah-picker-dropdown, .ant-picker-dropdown, [class*="picker-dropdown"], table.ant-picker-body');
        for (const c of calendars) {
          if (c.offsetWidth > 0 && c.offsetHeight > 0) return true;
        }
        // 也检查是否有 day 单元格
        const cells = document.querySelectorAll('td[class*="picker-cell"], .ant-picker-cell');
        for (const c of cells) {
          if (c.offsetWidth > 0 && c.offsetHeight > 0) return true;
        }
        return false;
      }, { timeout: 10000 });
      process.stderr.write('[info] 日历面板已出现\n');
    } catch (e) {
      process.stderr.write(`[warn] 日历面板未出现: ${e.message}\n`);
    }
    await sleep(1000, 1500);

    // 提取目标日期的日数字（如 "6月6日" -> 6）
    const dayNum = parseInt(targetDateText.replace(/[^0-9]/g, '').slice(-2), 10);
    process.stderr.write(`[debug] 目标日数字: ${dayNum}\n`);

    // 尝试多种方式点击目标日期
    // 方式1: 通过文本匹配（如 "6月6日" 或 "6"）
    let dateClicked = false;

    // 尝试 getByText 找目标日期
    try {
      const dateOptions = [targetDateText, `${dayNum}日`, `${dayNum}`];
      for (const opt of dateOptions) {
        const loc = page.getByText(opt, { exact: false });
        const count = await loc.count();
        for (let i = 0; i < count; i++) {
          try {
            await loc.nth(i).scrollIntoViewIfNeeded();
            await sleep(200, 400);
            await loc.nth(i).click({ timeout: 5000 });
            // 验证点击是否成功了（点击后日历面板是否关闭了）
            await page.waitForFunction(() => {
              const panels = document.querySelectorAll('.cheetah-picker-dropdown, .ant-picker-dropdown');
              for (const p of panels) {
                if (p.offsetWidth > 0 && p.offsetHeight > 0) return false;
              }
              return true;
            }, { timeout: 3000 }).catch(() => {});
            dateClicked = true;
            process.stderr.write(`[info] 已点击日期 "${opt}"\n`);
            break;
          } catch (e) {
            continue;
          }
        }
        if (dateClicked) break;
      }
    } catch (e) {
      process.stderr.write(`[debug] getByText 日期选择失败: ${e.message}\n`);
    }

    // 方式2: 通过 evaluate 查找日历单元格并点击
    if (!dateClicked) {
      try {
        const cellInfo = await page.evaluate((day) => {
          // 查找所有可能的日历单元格
          const cells = document.querySelectorAll(
            'td[class*="picker-cell"], .ant-picker-cell, ' +
            'td[class*="cell"], .cheetah-picker-cell, ' +
            'td.ant-picker-cell-in-view'
          );
          
          for (const cell of cells) {
            const text = cell.textContent?.trim() || '';
            const r = cell.getBoundingClientRect();
            if (r.width < 10 || r.height < 10) continue;
            if (text === String(day) || text === `${day}日`) {
              // 检查是否是当月/有效日期
              const classList = cell.className || '';
              if (classList.includes('disabled') || classList.includes('out-of-range')) continue;
              return { x: r.left + r.width / 2, y: r.top + r.height / 2, text, class: classList.slice(0, 60) };
            }
          }
          return null;
        }, dayNum);

        if (cellInfo) {
          await page.mouse.click(cellInfo.x, cellInfo.y);
          await sleep(500, 1000);
          dateClicked = true;
          process.stderr.write(`[info] 已点击日历中的 "${cellInfo.text}" 日 (${cellInfo.class})\n`);
        } else {
          process.stderr.write(`[warn] 未在日历中找到日为 "${dayNum}" 的有效单元格\n`);
        }
      } catch (e) {
        process.stderr.write(`[warn] 日历单元格点击失败: ${e.message}\n`);
      }
    }

    // 方式3: 键盘导航
    if (!dateClicked) {
      process.stderr.write('[info] 尝试键盘导航选择日期...\n');
      // 先按 Home 跳到当月第一天，再按 Right 到目标天数
      for (let i = 0; i < 7; i++) {
        await page.keyboard.press('ArrowLeft');
        await sleep(50, 100);
      }
      for (let i = 1; i < dayNum; i++) {
        await page.keyboard.press('ArrowRight');
        await sleep(50, 100);
      }
      await page.keyboard.press('Enter');
      await sleep(800, 1200);
      dateClicked = true;
    }

    await sleep(1000, 1500);
    return dateClicked;
  }

  // 辅助函数：展开下拉并选择目标选项
  // 改进版：支持 Ant Design 组件 + 虚拟滚动
  async function selectDropdown(page, triggerText, optionText, keyboardStrategy) {
    // 1. 点击下拉触发器
    const clicked = await clickByText(page, triggerText);
    if (!clicked) {
      process.stderr.write(`[warn] 未找到下拉触发器: "${triggerText}"\n`);
      return false;
    }

    // 2. 等待下拉菜单出现（Ant Design 会渲染到 body 末尾）
    process.stderr.write(`[info] 等待下拉菜单出现...\n`);
    await sleep(1500, 2000);

    // 等待 Ant Design 下拉菜单渲染
    try {
      await page.waitForFunction(() => {
        const selectors = [
          '.ant-select-dropdown',
          '.ant-picker-dropdown',
          '[class*="select-dropdown"]',
          '[class*="picker-dropdown"]',
          '.ant-dropdown-menu',
          '[class*="dropdown"]',
        ];
        for (const sel of selectors) {
          const el = document.querySelector(sel);
          if (el && el.offsetWidth > 0 && el.offsetHeight > 0) return true;
        }
        const optionSelectors = [
          '.ant-select-item-option',
          '.ant-picker-cell',
          'li[role="option"]',
          '[class*="select-item"]',
        ];
        for (const sel of optionSelectors) {
          if (document.querySelectorAll(sel).length > 0) return true;
        }
        return false;
      }, { timeout: 10000 });
      process.stderr.write(`[info] 下拉菜单已出现\n`);
    } catch (e) {
      process.stderr.write(`[warn] 下拉菜单未出现: ${e.message}\n`);
    }
    await sleep(1000, 1500);

    // 3. 先尝试直接点击选项（处理虚拟滚动）
    // 策略：在下拉容器内查找目标 → 如果找不到，在容器内滚动 → 再次查找
    let optionClicked = false;

    // 3.1 在下拉菜单容器内查找并点击目标选项（支持虚拟滚动）
    try {
      const findResult = await page.evaluate((target) => {
        // 查找下拉菜单容器
        const dropdownSelectors = [
          '.ant-select-dropdown',
          '[class*="select-dropdown"]',
          '[class*="dropdown"]',
          '.ant-picker-dropdown',
        ];
        let dropdown = null;
        for (const sel of dropdownSelectors) {
          const el = document.querySelector(sel);
          if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
            dropdown = el;
            break;
          }
        }

        // 在下拉容器内查找目标选项
        const findOption = () => {
          const optionSelectors = [
            '.ant-select-item-option',
            '[class*="select-item"]',
            'li[role="option"]',
            'div[role="option"]',
          ];
          for (const sel of optionSelectors) {
            const options = dropdown ? dropdown.querySelectorAll(sel) : document.querySelectorAll(sel);
            for (const opt of options) {
              const text = opt.textContent?.trim() || '';
              const r = opt.getBoundingClientRect();
              if (r.width < 5 || r.height < 5) continue;
              // 精确文本匹配 或 纯数字匹配（归一化前导零）
              const targetNum = parseInt(target.replace(/[^0-9]/g, ''), 10);
              const textNum = parseInt(text.replace(/[^0-9]/g, ''), 10);
              if (text === target
                  || (text.replace(/[^0-9]/g, '') === target.replace(/[^0-9]/g, ''))
                  || (!isNaN(targetNum) && !isNaN(textNum) && targetNum === textNum && textNum >= 0)) {
                return { el: opt, text, x: r.left + r.width / 2, y: r.top + r.height / 2 };
              }
            }
          }
          // 全局搜索（兜底）
          const all = document.querySelectorAll('*');
          for (const el of all) {
            const text = el.textContent?.trim() || '';
            const r = el.getBoundingClientRect();
            if (r.width < 5 || r.height < 5) continue;
            if (text === target && el.children.length === 0) {
              return { el, text, x: r.left + r.width / 2, y: r.top + r.height / 2 };
            }
          }
          return null;
        };

        // 第一次查找
        let found = findOption();
        if (found) return { found: true, x: found.x, y: found.y, text: found.text, scrolled: false };

        // 如果没找到且存在下拉容器，尝试在容器内滚动
        if (dropdown) {
          const scrollable = dropdown.querySelector('[class*="scroll"]') || dropdown;
          // 向下滚动几次，每次滚动后查找
          for (let i = 0; i < 5; i++) {
            scrollable.scrollTop += 200;
            found = findOption();
            if (found) return { found: true, x: found.x, y: found.y, text: found.text, scrolled: true };
          }
          // 向上滚动到顶部再试
          scrollable.scrollTop = 0;
          found = findOption();
          if (found) return { found: true, x: found.x, y: found.y, text: found.text, scrolled: true };
        }

        return { found: false };
      }, optionText);

      if (findResult.found) {
        await page.mouse.click(findResult.x, findResult.y);
        process.stderr.write(`[info] 已点击选项 "${findResult.text}" (虚拟滚动: ${findResult.scrolled ? '是' : '否'})\n`);
        await sleep(800, 1200);
        optionClicked = true;
      } else {
        process.stderr.write(`[warn] 在下拉菜单中未找到选项: "${optionText}"\n`);
      }
    } catch (e) {
      process.stderr.write(`[warn] 下拉菜单内查找失败: ${e.message}\n`);
    }

    // 3.2 兜底：使用 clickByText
    if (!optionClicked) {
      const clicked2 = await clickByText(page, optionText);
      if (clicked2) {
        await sleep(800, 1200);
        optionClicked = true;
      }
    }

    if (optionClicked) return true;

    // 4. 直接点击失败，使用键盘导航
    if (keyboardStrategy === 'direct') {
      process.stderr.write(`[warn] 直接点击失败且策略为 direct，跳过\n`);
      await page.mouse.click(50, 50);
      await sleep(300, 500);
      return false;
    }

    process.stderr.write(`[info] 直接点击失败，使用键盘导航: ${keyboardStrategy}\n`);

    if (keyboardStrategy === 'end') {
      await page.keyboard.press('End');
      await sleep(300, 500);
    } else if (keyboardStrategy === 'home') {
      await page.keyboard.press('Home');
      await sleep(300, 500);
    } else if (keyboardStrategy.startsWith('home:')) {
      const count = parseInt(keyboardStrategy.split(':')[1], 10);
      // 先用JS滚动下拉容器到顶部
      await page.evaluate(() => {
        const dropdown = document.querySelector('.ant-select-dropdown, [class*="select-dropdown"], [class*="picker-dropdown"]');
        if (dropdown) {
          const scrollable = dropdown.querySelector('[class*="list"]') || dropdown.querySelector('[class*="scroll"]') || dropdown;
          scrollable.scrollTop = 0;
        }
      });
      await sleep(500, 800);

      // 尝试直接点击目标
      let clickedAfterScroll = false;
      try {
        const loc = page.getByText(optionText, { exact: true });
        const cnt = await loc.count();
        for (let j = 0; j < cnt; j++) {
          try {
            await loc.nth(j).scrollIntoViewIfNeeded({ timeout: 2000 });
            await loc.nth(j).click({ timeout: 3000 });
            clickedAfterScroll = true;
            process.stderr.write(`[info] 滚动到顶部后直接点击了选项: ${optionText}\n`);
            break;
          } catch (e) { continue; }
        }
      } catch (e) {}

      if (!clickedAfterScroll) {
        // 关键修复：用 ArrowUp 回到列表顶部，再 ArrowDown count 次
        process.stderr.write(`[debug] 键盘: ArrowUp 20次 → ArrowDown ${count}次\n`);
        for (let i = 0; i < 20; i++) {
          await page.keyboard.press('ArrowUp');
          await sleep(80, 120);
        }
        await sleep(500, 800);
        for (let i = 0; i < count; i++) {
          await page.keyboard.press('ArrowDown');
          await sleep(150, 250);
        }
      }
    } else if (keyboardStrategy.startsWith('down:')) {
      const count = parseInt(keyboardStrategy.split(':')[1], 10);
      // 关键修复：先用大量 ArrowUp 确保焦点回到列表顶部
      // Ant Design 虚拟滚动 Select 打开时焦点不在第一项，scrollTop=0/PageUp/Home 都不可靠
      // 只有 ArrowUp 逐项移动焦点，虚拟滚动会跟随渲染
      process.stderr.write(`[debug] 键盘: 先 ArrowUp 20次回到顶部，再 ArrowDown ${count}次\n`);
      for (let i = 0; i < 20; i++) {
        await page.keyboard.press('ArrowUp');
        await sleep(80, 120);
      }
      await sleep(500, 800);

      // 焦点现在应该在第一项，ArrowDown count 次到达目标
      for (let i = 0; i < count; i++) {
        await page.keyboard.press('ArrowDown');
        await sleep(150, 250);
      }
    } else if (keyboardStrategy.startsWith('up:')) {
      const count = parseInt(keyboardStrategy.split(':')[1], 10);
      for (let i = 0; i < count; i++) {
        await page.keyboard.press('ArrowUp');
        await sleep(100, 200);
      }
    }

    // 按 Enter 确认选择
    await page.keyboard.press('Enter');
    await sleep(800, 1200);

    // 验证是否选中了目标
    const selected = await clickByText(page, optionText);
    if (selected) {
      await page.keyboard.press('Enter');
      await sleep(500, 800);
    }

    return true;
  }

  // 4.1 选择日期
  const dateText = `${month}月${String(day).padStart(2, '0')}日`;
  const dateTrigger = await page.evaluate(() => {
    const all = document.querySelectorAll('div, span');
    for (const e of all) {
      const text = e.textContent?.trim() || '';
      const r = e.getBoundingClientRect();
      if (r.width > 30 && r.height > 15 && r.width < 400 && text.match(/^\d{1,2}月\d{1,2}日$/) && text.length < 15) {
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, text };
      }
    }
    return null;
  });
  if (dateTrigger) {
    process.stderr.write(`[info] 找到日期下拉: "${dateTrigger.text}"\n`);
    // 日期下拉：先尝试直接点击，再用键盘导航兜底
    // 使用 home 策略先回到列表开头，然后用 ArrowDown 导航
    // 传入具体的导航步数 (从列表开头算起，第0项=列表第一项)
    const now = new Date();
    const todayDate = now.getDate();
    const todayMonth = now.getMonth() + 1;
    let dateStep = day - todayDate;
    // 跨月处理（简单情况：下个月初）
    if (dateStep < 0) dateStep += new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
    process.stderr.write(`[info] 日期导航步数: ${dateStep} (今天${todayMonth}月${todayDate}日 → 目标${month}月${day}日)\n`);
    const dateOk = await selectDropdown(page, dateTrigger.text, dateText, `home:${dateStep}`);
    if (!dateOk) process.stderr.write(`[warn] 日期选择可能失败: ${dateText}\n`);
  }

  // 4.2 选择小时 - 使用 evaluate 直接滚动虚拟列表 + getByText 精确定位（修复 Ant Design 虚拟滚动问题）
  const hourText = `${hours}点`;
  process.stderr.write(`[info] 目标小时: ${hourText}\n`);

  // 辅助函数：在 Ant Design 虚拟滚动 Select 中选择选项
  // 策略：打开下拉 → evaluate 滚动虚拟列表到目标位置 → getByText 点击 → 相对键盘导航兜底
  // 关键修复：键盘兜底从绝对定位(Home→ArrowDown N)改为相对定位(ArrowUp/ArrowDown |target-current|)
  // 因为 Ant Design 虚拟滚动中 Home/ArrowUp N次 不可靠，无法保证回到列表顶部
  async function selectVirtualOption(page, triggerX, triggerY, targetText, targetIndex, currentNum) {
    // 1. 点击触发器打开下拉
    await page.mouse.click(triggerX, triggerY);
    await sleep(1500, 2000);

    // 2. 等待下拉菜单出现
    try {
      await page.waitForFunction(() => {
        const dd = document.querySelector('[class*="select-dropdown"], [class*="picker-dropdown"], .ant-select-dropdown');
        return dd && dd.offsetWidth > 0;
      }, { timeout: 8000 });
      process.stderr.write(`[info] 下拉菜单已出现\n`);
    } catch (e) {
      process.stderr.write(`[warn] 下拉菜单未出现: ${e.message}\n`);
    }
    await sleep(500, 800);

    // 3. 用 evaluate 在虚拟列表中滚动到目标位置，然后查找并点击
    const ITEM_HEIGHT = 32;
    const scrollResult = await page.evaluate(({ target, targetIdx, itemHeight }) => {
      const dropdownSelectors = [
        '[class*="select-dropdown"]',
        '[class*="picker-dropdown"]',
        '.ant-select-dropdown',
        '[class*="dropdown"]',
      ];
      let dropdown = null;
      for (const sel of dropdownSelectors) {
        const el = document.querySelector(sel);
        if (el && el.offsetWidth > 0 && el.offsetHeight > 0) {
          dropdown = el;
          break;
        }
      }
      if (!dropdown) return { success: false, error: 'dropdown not found' };

      // 查找可滚动的列表容器
      const scrollableSelectors = [
        '[class*="rc-virtual-list-holder"]',
        '[class*="virtual-list"]',
        '[class*="scroll"]',
        '[class*="list"]',
      ];
      let scrollable = null;
      for (const sel of scrollableSelectors) {
        const el = dropdown.querySelector(sel);
        if (el && (el.scrollHeight > el.clientHeight || el.offsetHeight > 100)) {
          scrollable = el;
          break;
        }
      }
      if (!scrollable) scrollable = dropdown;

      // 滚动到目标位置
      scrollable.scrollTop = targetIdx * itemHeight;

      // 查找目标选项（灵活匹配 "8点"/"8"/"08"/"08点"）
      const allOptions = dropdown.querySelectorAll('[class*="select-item"], [class*="option"], li, div');
      for (const opt of allOptions) {
        const text = opt.textContent?.trim() || '';
        const r = opt.getBoundingClientRect();
        if (r.width < 10 || r.height < 10) continue;
        const targetNum = String(parseInt(target));
        const targetPadded = String(parseInt(target)).padStart(2, '0');
        const textClean = text.replace(/[时分点]/g, '').trim();
        if (text === target || text === targetNum || text === targetPadded ||
            textClean === targetNum || textClean === targetPadded ||
            text === targetPadded + '点' || text === '0' + targetNum + '点') {
          return { success: true, x: r.left + r.width / 2, y: r.top + r.height / 2, text };
        }
      }

      return { success: false, error: 'option not found after scroll' };
    }, { target: targetText, targetIdx: targetIndex, itemHeight: ITEM_HEIGHT });

    if (scrollResult.success) {
      await page.mouse.click(scrollResult.x, scrollResult.y);
      await sleep(500, 800);
      process.stderr.write(`[info] ✅ 通过 evaluate 滚动 + 点击成功选择: ${targetText}\n`);
      return true;
    }

    // 4. evaluate 没找到，尝试 getByText
    process.stderr.write(`[debug] evaluate 未找到，尝试 getByText...\n`);
    try {
      const locator = page.getByText(targetText, { exact: true });
      const count = await locator.count();
      process.stderr.write(`[debug] getByText("${targetText}") 找到 ${count} 个元素\n`);
      for (let i = 0; i < count; i++) {
        try {
          await locator.nth(i).scrollIntoViewIfNeeded({ timeout: 3000 });
          await locator.nth(i).click({ timeout: 3000 });
          process.stderr.write(`[info] ✅ 通过 getByText 成功选择: ${targetText}\n`);
          return true;
        } catch (e) { continue; }
      }
    } catch (e) {
      process.stderr.write(`[debug] getByText 失败: ${e.message}\n`);
    }

    // 5. 相对键盘导航兜底（核心修复）
    // 不使用 Home/ArrowUp N次 回到顶部（不可靠），而是根据当前值计算相对距离
    // Ant Design Select 打开下拉时，焦点在当前选中项，ArrowUp/ArrowDown 逐项移动
    const targetNum = parseInt(targetText.replace(/[^0-9]/g, ''), 10);
    const diff = targetNum - currentNum;
    process.stderr.write(`[debug] 相对键盘导航: 当前=${currentNum}, 目标=${targetNum}, 差值=${diff}\n`);

    if (diff > 0) {
      for (let i = 0; i < diff; i++) {
        await page.keyboard.press('ArrowDown');
        await sleep(80, 120);
      }
    } else if (diff < 0) {
      for (let i = 0; i < -diff; i++) {
        await page.keyboard.press('ArrowUp');
        await sleep(80, 120);
      }
    }
    await sleep(300, 500);
    await page.keyboard.press('Enter');
    await sleep(500, 800);
    process.stderr.write(`[info] 相对键盘导航完成: ${targetText} (从${currentNum}移动${Math.abs(diff)}步)\n`);
    return true;
  }

  // 找到小时下拉触发器
  const hourTrigger = await page.evaluate(() => {
    const all = document.querySelectorAll('div, span');
    for (const e of all) {
      const text = e.textContent?.trim() || '';
      const r = e.getBoundingClientRect();
      if (r.width > 30 && r.height > 15 && r.width < 400 && text.match(/^\d{1,2}点$/) && text.length < 15) {
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, text };
      }
    }
    return null;
  });

  if (hourTrigger) {
    process.stderr.write(`[info] 找到小时下拉: "${hourTrigger.text}"\n`);
    const currentHour = parseInt(hourTrigger.text.replace(/[^0-9]/g, ''), 10);
    await selectVirtualOption(page, hourTrigger.x, hourTrigger.y, hourText, hours, currentHour);
  } else {
    process.stderr.write(`[warn] 未找到小时下拉触发器\n`);
  }

  // 4.3 选择分钟（与小时使用相同的 selectVirtualOption 策略，失败会阻塞以提示问题）
  const minuteInterval = Math.floor(minutes / 5) * 5;
  const minuteText = `${minuteInterval}分`;
  process.stderr.write(`[info] 目标分钟: ${minuteText} (原始: ${minutes}分，取整到5分钟间隔)\n`);

  try {
    const minuteTrigger = await page.evaluate(() => {
      const all = document.querySelectorAll('div, span');
      for (const e of all) {
        const text = e.textContent?.trim() || '';
        const r = e.getBoundingClientRect();
        if (r.width > 30 && r.height > 15 && r.width < 400 && text.match(/^\d{1,2}分$/) && text.length < 15) {
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, text };
        }
      }
      return null;
    });

    if (minuteTrigger) {
      process.stderr.write(`[info] 找到分钟下拉: "${minuteTrigger.text}"\n`);
      const currentMinute = parseInt(minuteTrigger.text.replace(/[^0-9]/g, ''), 10);
      const minuteIdx = minuteInterval / 5;
      await selectVirtualOption(page, minuteTrigger.x, minuteTrigger.y, minuteText, minuteIdx, currentMinute);
    } else {
      process.stderr.write(`[warn] 未找到分钟下拉触发器\n`);
    }
  } catch (e) {
    process.stderr.write(`[warn] 分钟选择失败: ${e.message}\n`);
  }

  await sleep(500, 1000);

  // ── 验证三个选择器的值是否正确 ──
  const currentValues = await page.evaluate(() => {
    const values = {};
    const all = document.querySelectorAll('div, span');
    for (const e of all) {
      const text = e.textContent?.trim() || '';
      const r = e.getBoundingClientRect();
        if (r.width > 30 && r.height > 15 && r.width < 400) {
          if (text.match(/^\d{1,2}月\d{1,2}日$/) && text.length < 15) values.date = text;
          if (text.match(/^\d{1,2}点$/) && text.length < 15) values.hour = text;
          if (text.match(/^\d{1,2}分$/) && text.length < 15) values.minute = text;
        }
    }
    return values;
  });
  process.stderr.write(`[debug] 当前选择值: ${JSON.stringify(currentValues)}\n`);

  const expectedDate = `${month}月${day}日`;
  const expectedHour = `${hours}点`;
  const expectedMinute = `${minuteInterval}分`;

  // 验证：提取数字比较（兼容 "6月06日" vs "6月6日"）
  const normalizeDate = (s) => { const m = s.match(/(\d+)月(\d+)日/); return m ? { m: +m[1], d: +m[2] } : null; };
  const dCur = normalizeDate(currentValues.date);
  const dExp = normalizeDate(expectedDate);
  if (!dCur || !dExp || dCur.m !== dExp.m || dCur.d !== dExp.d) {
    process.stderr.write(`[warn] 日期不匹配: 当前="${currentValues.date}", 预期="${expectedDate}"\n`);
  } else {
    process.stderr.write(`[info] ✅ 日期正确: ${currentValues.date}\n`);
  }
  if (currentValues.hour !== expectedHour) {
    process.stderr.write(`[warn] 小时不匹配: 当前="${currentValues.hour}", 预期="${expectedHour}"\n`);
  } else {
    process.stderr.write(`[info] ✅ 小时正确: ${currentValues.hour}\n`);
  }
  if (currentValues.minute !== expectedMinute) {
    process.stderr.write(`[warn] 分钟不匹配: 当前="${currentValues.minute}", 预期="${expectedMinute}"\n`);
  } else {
    process.stderr.write(`[info] ✅ 分钟正确: ${currentValues.minute}\n`);
  }

  // ── 第五步：点击弹窗中的"定时发布"按钮提交 ──
  // 弹窗在页面中间偏上，底部按钮在页面底部。选 y 坐标最小的（最靠上的）
  const confirmBtn = await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('button'));
    const matches = [];
    for (const btn of buttons) {
      const text = btn.textContent?.trim();
      if (text === '定时发布') {
        const r = btn.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          matches.push({ x: r.left + r.width / 2, y: r.top + r.height / 2, text, class: btn.className?.slice(0, 50) });
        }
      }
    }
    // 选 y 坐标最小的（最靠上的，即弹窗内的）
    if (matches.length > 0) {
      matches.sort((a, b) => a.y - b.y);
      return matches[0];
    }
    return null;
  });

  if (confirmBtn) {
    process.stderr.write(`[info] 点击弹窗"定时发布"按钮: (${Math.round(confirmBtn.x)}, ${Math.round(confirmBtn.y)})\n`);
    await page.mouse.click(confirmBtn.x, confirmBtn.y);
  } else {
    // 兜底：用 locator，找弹窗区域内的
    try {
      const allBtns = await page.locator('button:has-text("定时发布")').all();
      // 选最靠上的
      let topBtn = null;
      let topY = Infinity;
      for (const btn of allBtns) {
        const box = await btn.boundingBox();
        if (box && box.y < topY) {
          topY = box.y;
          topBtn = btn;
        }
      }
      if (topBtn) {
        await topBtn.click({ timeout: 8000 });
        process.stderr.write('[info] 已点击弹窗"定时发布"按钮（locator）\n');
      } else {
        throw new Error('未找到弹窗中的"定时发布"按钮');
      }
    } catch (e) {
      throw new Error(`未找到弹窗中的"定时发布"按钮: ${e.message}`);
    }
  }

  process.stderr.write('[info] 已提交定时发布请求\n');
  await sleep(3000, 5000);
  await waitForStable(page);

  // ── 第六步：结果校验 ──
  const resultUrl = page.url();
  process.stderr.write(`[debug] 提交后URL: ${resultUrl}\n`);

  try { await page.screenshot({ path: '/tmp/bjh-schedule-final.png', fullPage: false }); } catch {}

  const allMessages = await page.evaluate(() => {
    const msgs = [];
    document.querySelectorAll('[class*="toast"], [class*="message"], [class*="notice"], [class*="notification"], [class*="alert"]').forEach(el => {
      const t = el.textContent?.trim();
      if (t && t.length < 200 && el.offsetParent !== null) msgs.push({ type: 'toast', text: t });
    });
    return msgs;
  });

  let submitSuccess = true;
  let failReason = '';
  const errorKeywords = ['请选择', '失败', '错误', '不能为空', '必填', '请填写', '格式不正确', '审核不通过', '发布失败', '超出范围'];
  for (const msg of allMessages) {
    for (const kw of errorKeywords) {
      if (msg.text.includes(kw)) {
        submitSuccess = false;
        failReason = msg.text;
        process.stderr.write(`[error] 提交被拒绝: ${msg.text}\n`);
        break;
      }
    }
    if (!submitSuccess) break;
  }

  if (submitSuccess && !resultUrl.includes('/edit')) {
    process.stderr.write(`[info] URL已跳转，提交成功\n`);
  }

  process.stderr.write(`[info] 百家号定时发布流程完成 (success=${submitSuccess})\n`);

  if (!submitSuccess) {
    throw new Error(`定时发布提交失败: ${failReason}`);
  }
}

async function setCover(page, coverPath) {
  try {
    // 判断是否是URL
    const isUrl = coverPath.startsWith('http://') || coverPath.startsWith('https://');
    let localPath = coverPath;

    if (isUrl) {
      // 下载URL图片到临时文件
      process.stderr.write(`[info] 检测到封面URL，正在下载: ${coverPath}\n`);
      const tempDir = tmpdir();
      const tempFile = join(tempDir, `cover-${Date.now()}.png`);

      try {
        const response = await fetch(coverPath);
        if (!response.ok) {
          throw new Error(`下载失败: ${response.status} ${response.statusText}`);
        }
        const arrayBuffer = await response.arrayBuffer();
        const buffer = Buffer.from(arrayBuffer);
        writeFileSync(tempFile, buffer);
        localPath = tempFile;
        process.stderr.write(`[info] 封面图片已下载到: ${tempFile}\n`);
      } catch (downloadErr) {
        throw new Error(`下载封面图片失败: ${downloadErr.message}`);
      }
    }

    const paths = localPath.split(',').map(p => p.trim()).filter(Boolean);

    // 百家号封面上传流程：
    // 1. 点击"选择封面"区域打开弹窗
    // 2. 点击"点击本地上传"触发 filechooser
    // 3. 选择文件上传（单文件，filechooser 不支持 multiple）
    // 4. 点击"确定"确认

    // 滚动到封面区域确保可见
    await page.evaluate(() => {
      const cover = document.getElementById('bjhNewsCover');
      if (cover) cover.scrollIntoView({ behavior: 'instant', block: 'center' });
    });
    await sleep(1000, 1500);

    // 先检查封面是否已设置（避免重复上传导致找不到"选择封面"）
    const coverAlreadySet = await page.evaluate(() => {
      // 有预览图且显示"编辑更换"，说明封面已设置
      for (const el of document.querySelectorAll('span, div, a, button')) {
        const text = el.textContent?.trim() || '';
        if ((text === '编辑更换' || text === '更换封面') && el.offsetWidth > 20) return true;
      }
      // 检查封面区域内是否有图片
      const cover = document.getElementById('bjhNewsCover');
      if (cover) {
        const img = cover.querySelector('img');
        if (img && img.naturalWidth > 10) return true;
      }
      return false;
    });

    let coverModalOpened = false;

    if (coverAlreadySet) {
      process.stderr.write('[info] 封面已设置，尝试点击"编辑更换"以重新上传指定封面\n');
      try {
        const editBtn = page.locator('text=编辑更换').first();
        if (await editBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
          await editBtn.scrollIntoViewIfNeeded().catch(() => {});
          await sleep(500, 800);
          await editBtn.click({ force: true, timeout: 8000 });
          await sleep(3000, 4000);
          // 验证弹窗是否打开
          coverModalOpened = await page.evaluate(() => {
            for (const el of document.querySelectorAll('*')) {
              const t = el.textContent || '';
              if ((t.includes('本地上传') || t.includes('上传图片') || t.includes('图片上传'))
                  && el.offsetWidth > 10 && el.offsetHeight > 10
                  && el.getBoundingClientRect().top > 100) {
                return true;
              }
            }
            for (const el of document.querySelectorAll('input[type="file"]')) {
              if ((el.accept || '').includes('image')) return true;
            }
            return false;
          });
          if (coverModalOpened) {
            process.stderr.write('[info] 通过"编辑更换"打开封面弹窗成功\n');
          } else {
            process.stderr.write('[warn] 点击"编辑更换"后弹窗未打开，尝试打开新封面\n');
          }
        }
      } catch (e) {
        process.stderr.write(`[warn] 点击"编辑更换"失败: ${e.message.slice(0, 100)}\n`);
      }
    }

    // 若封面未设置或"编辑更换"未打开弹窗，则尝试打开新封面弹窗
    // ⚠️ 关键：必须用 Playwright locator.click() 产生 isTrusted=true 的真实鼠标事件
    //    百家号 React 组件会检查 event.isTrusted，dispatchEvent 创建的合成事件会被拒绝
    // ⚠️ 重要：点击后必须验证弹窗确实打开了
    const MAX_COVER_CLICK_RETRIES = 3;

    for (let attempt = 1; attempt <= MAX_COVER_CLICK_RETRIES && !coverModalOpened; attempt++) {
      process.stderr.write(`[info] 打开封面弹窗 (第${attempt}/${MAX_COVER_CLICK_RETRIES}次尝试)...)\n`);

      let coverClicked = false;

      // 方式1 (首选): Playwright locator.click → 产生真实鼠标事件 (isTrusted=true)
      // 兼容旧版"选择封面"和新版"设置封面"
      try {
        for (const coverText of ['选择封面', '设置封面']) {
          const coverLocator = page.locator(`text="${coverText}"`).first();
          if (await coverLocator.isVisible({ timeout: 3000 }).catch(() => false)) {
            await coverLocator.scrollIntoViewIfNeeded().catch(() => {});
            await sleep(500, 800);
            await coverLocator.click({ force: true, timeout: 8000 });
            coverClicked = true;
            process.stderr.write(`[info] Playwright locator.click "${coverText}" 成功\n`);
            break;
          }
        }
        if (!coverClicked) {
          process.stderr.write(`[debug] "选择封面"/"设置封面" locator 不可见，尝试其他方式\n`);
        }
      } catch (e) {
        process.stderr.write(`[debug] locator.click 失败: ${e.message.slice(0, 100)}\n`);
      }

      // 方式2 (兜底): 选择"单图"模式（新版UI：先选单图/三图再上传）
      if (!coverClicked) {
        try {
          const singleRadio = page.locator('text=单图').first();
          if (await singleRadio.isVisible({ timeout: 3000 }).catch(() => false)) {
            await singleRadio.scrollIntoViewIfNeeded().catch(() => {});
            await sleep(300, 500);
            await singleRadio.click({ force: true, timeout: 5000 });
            coverClicked = true;
            process.stderr.write('[info] 点击"单图"单选按钮\n');
          }
        } catch (e) {
          process.stderr.write(`[debug] 点击"单图"失败: ${e.message.slice(0, 100)}\n`);
        }
      }

      // 方式3 (兜底): evaluate 派发合成事件（兼容旧版"选择封面"和新版"设置封面"）
      if (!coverClicked) {
        try {
          const clicked = await page.evaluate(() => {
            const all = document.querySelectorAll('span, div, button');
            for (const el of all) {
              const text = el.textContent?.trim() || '';
              if ((text === '选择封面' || text === '设置封面') && el.offsetWidth > 30) {
                const r = el.getBoundingClientRect();
                if (r.width > 30 && r.height > 20) {
                  const eventTypes = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
                  for (const type of eventTypes) {
                    el.dispatchEvent(new MouseEvent(type, {
                      bubbles: true, cancelable: true, view: window,
                      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2,
                      button: 0,
                    }));
                  }
                  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
                }
              }
            }
            return null;
          });
          if (clicked) {
            coverClicked = true;
            process.stderr.write(`[info] evaluate 派发封面事件: (${Math.round(clicked.x)}, ${Math.round(clicked.y)})\n`);
          }
        } catch {}
      }

      // 方式4 (最终兜底): 直接点 #bjhNewsCover 容器
      if (!coverClicked) {
        try {
          await page.locator('#bjhNewsCover').first().click({ force: true, timeout: 5000 });
          coverClicked = true;
          process.stderr.write('[info] 点击 #bjhNewsCover 容器\n');
        } catch {}
      }

      // 等待弹窗渲染
      await sleep(3000, 4000);

      // ── 验证弹窗是否真的打开了 ──
      coverModalOpened = await page.evaluate(() => {
        // 方法A: 检查是否有"本地上传"/"上传图片"等文字出现（弹窗特征）
        const all = document.querySelectorAll('*');
        for (const el of all) {
          const t = el.textContent || '';
          if ((t.includes('本地上传') || t.includes('上传图片') || t.includes('图片上传'))
              && el.offsetWidth > 10 && el.offsetHeight > 10
              && el.getBoundingClientRect().top > 100) {
            return true;
          }
        }
        // 方法B: 检查是否有 accept 含 image 的 file input 出现
        for (const el of document.querySelectorAll('input[type="file"]')) {
          if ((el.accept || '').includes('image')) return true;
        }
        return false;
      });

      if (!coverModalOpened && attempt < MAX_COVER_CLICK_RETRIES) {
        process.stderr.write(`[warn] 封面弹窗未打开，准备重试...\n`);
        // 重试前先滚动一下确保元素在视口内
        await page.evaluate(() => {
          const cover = document.getElementById('bjhNewsCover');
          if (cover) cover.scrollIntoView({ behavior: 'instant', block: 'center' });
        });
        await sleep(1500, 2500);
      }
    }

    if (!coverModalOpened) {
      throw new Error(`封面弹窗在 ${MAX_COVER_CLICK_RETRIES} 次尝试后仍未打开。可能原因：页面未完全加载、有遮罩层阻挡、或百家号UI已更新。`);
    }
    process.stderr.write(`[info] 封面弹窗已确认打开\n`);

    // 点击"点击本地上传"触发 filechooser
    const uploadBtn = page.locator('text=点击本地上传').first();
    let fileUploaded = false;

    try {
      const [fileChooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 10000 }),
        uploadBtn.click({ force: true }),
      ]);

      // 百家号封面 filechooser 仅支持单文件上传，取第一张
      if (paths.length > 1) {
        process.stderr.write(`[warn] 封面图仅支持单张上传，传入 ${paths.length} 张，仅使用第一张: ${paths[0]}\n`);
      }
      await fileChooser.setFiles(paths[0]);
      fileUploaded = true;
    } catch (filechooserErr) {
      process.stderr.write(`[warn] filechooser 超时，尝试直接 setInputFiles: ${filechooserErr.message}\n`);
    }

    // 兜底：精确查找 image 类型的 file input（避免误选 video input）
    if (!fileUploaded) {
      try {
        const allFileInputs = await page.evaluate(() => {
          return Array.from(document.querySelectorAll('input[type="file"]')).map((el, i) => ({
            index: i,
            accept: el.accept || '(空)',
            multiple: el.multiple,
            class: el.className?.slice(0, 60),
            visible: el.offsetParent !== null,
          }));
        });
        process.stderr.write(`[debug] 当前页面共 ${allFileInputs.length} 个 file input\n`);
        allFileInputs.forEach(fi =>
          process.stderr.write(`[debug]   [${fi.index}] accept=${fi.accept} visible=${fi.visible}\n`));

        // 优先找 accept 包含 image 的 input
        let targetInput = page.locator('input[type="file"][accept*="image"]').first();
        if (await targetInput.count() === 0) {
          // 如果没有 image 的，检查是否所有都是 video 的 → 说明弹窗没打开
          const hasVideoOnly = allFileInputs.every(fi => (fi.accept || '').includes('video'));
          if (hasVideoOnly && allFileInputs.length > 0) {
            throw new Error('封面弹窗未正确打开：仅找到 video 类型 file input，无法上传图片。');
          }
          // 兜底：取第一个非 video 的
          targetInput = page.locator('input[type="file"]:not([accept*="video"])').first();
          if (await targetInput.count() === 0) {
            targetInput = page.locator('input[type="file"]').first();
          }
        }

        await targetInput.setInputFiles(paths[0]);
        fileUploaded = true;
        process.stderr.write('[info] 通过 setInputFiles 直接上传封面成功\n');

        // ── 诊断：上传后截图 ──
        try {
          await page.screenshot({ path: join(diagDir, 'diag_after_setInputFiles.png'), fullPage: false });
          process.stderr.write(`[debug] 诊断: setInputFiles 后截图已保存\n`);

          // 检查"选择封面"是否还在（如果在说明上传没生效）
          const coverStillEmpty = await page.evaluate(() => {
            for (const el of document.querySelectorAll('*')) {
              if (el.textContent?.trim() === '选择封面' && el.offsetWidth > 30 && el.offsetHeight > 20) {
                const r = el.getBoundingClientRect();
                if (r.top > 200 && r.top < 600) return true;
              }
            }
            return false;
          });
          process.stderr.write(`[debug] 诊断: 封面区域仍显示"选择封面": ${coverStillEmpty}\n`);
        } catch(e) {}
      } catch (directErr) {
        throw new Error(`所有封面上传方式均失败: ${directErr.message}`);
      }
    }

    await sleep(5000, 7000);

    // 点击"确定"按钮确认封面（可能不存在，新版UI可能直接上传）
    try {
      const confirmBtn = page.locator('button:has-text("确定"), .cheetah-btn:has-text("确定")').first();
      await confirmBtn.click({ force: true, timeout: 10000 });
      await sleep(2000, 3000);
      process.stderr.write('[info] 封面图已通过"确定"按钮确认\n');
    } catch (e) {
      process.stderr.write(`[warn] "确定"按钮未找到（新版UI可能无此按钮）: ${e.message}\n`);
    }

    // 清理临时文件
    if (isUrl && localPath !== coverPath) {
      try {
        unlinkSync(localPath);
        process.stderr.write(`[info] 临时封面文件已清理: ${localPath}\n`);
      } catch (cleanupErr) {
        process.stderr.write(`[warn] 清理临时文件失败: ${cleanupErr.message}\n`);
      }
    }
  } catch (err) {
    process.stderr.write(`[warn] 封面上传失败: ${err.message}\n`);
  }
}

async function clickCheckbox(page, ...labels) {
  for (const label of labels) {
    try {
      const el = page.locator(`text=${label}`).first();
      await el.scrollIntoViewIfNeeded().catch(() => {});
      await el.click({ timeout: 5000 });
      await sleep(200, 400);
    } catch {}
  }
}

async function setCategory(page, category) {
  try {
    // 百家号分类通常是一个下拉选择
    const catSelector = page.locator('[class*="category"], [class*="classify"], text=选择分类').first();
    const count = await catSelector.count();
    if (count > 0) {
      await catSelector.click({ timeout: 5000 });
      await sleep(500, 1000);

      // 在下拉列表中选择分类
      const option = page.locator(`text=${category}`).first();
      await option.click({ timeout: 5000 });
      await sleep(300, 500);
    }
  } catch {
    // 分类设置失败不阻塞
  }
}

async function pasteMarkdownAsRichText(page, markdownContent, editorSelector) {
  const html = marked.parse(markdownContent, { breaks: true, gfm: true });
  await page.evaluate(
    ({ html, selector }) => {
      // 找到最后一个 contenteditable 元素（正文区域，非标题）
      const editors = document.querySelectorAll(selector);
      const editor = editors.length > 1 ? editors[editors.length - 1] : editors[0];
      if (!editor) return;
      editor.focus();
      const dt = new DataTransfer();
      dt.setData('text/html', html);
      dt.setData('text/plain', editor.textContent);
      const evt = new ClipboardEvent('paste', {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
      });
      editor.dispatchEvent(evt);
    },
    { html, selector: editorSelector },
  );
  await sleep(500, 1000);
}

async function typePlainText(page, content) {
  const paragraphs = content.split('\n');
  for (let i = 0; i < paragraphs.length; i++) {
    const para = paragraphs[i];
    if (para) {
      await page.keyboard.type(para, { delay: 30 + Math.random() * 50 });
    }
    if (i < paragraphs.length - 1) {
      await page.keyboard.press('Enter');
      await sleep(100, 300);
    }
  }
}
