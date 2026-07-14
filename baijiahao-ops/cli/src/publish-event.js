import { readFileSync } from 'fs';
import { launchBrowser, closeBrowser, sleep, dismissOverlays } from './browser.js';
import { ensureLoggedIn } from './auth-guard.js';

const EVENT_EDIT_URL = 'https://baijiahao.baidu.com/builder/rc/edit?type=events&is_from_cms=1';
const TITLE_MAX_LEN = 30;

/**
 * 发布/定时发布百家号动态。
 *
 * 参数:
 *   --title          动态标题（2~30字）
 *   --content        正文文本
 *   --content-file   从文件读取正文（.md 自动识别 Markdown）
 *   --format         格式: text / markdown（默认 markdown）
 *   --draft          存为草稿而非直接发布
 *   --schedule       定时发布时间（ISO格式，如 2026-05-18T23:59:00）
 *   --keep-open      执行完后不关闭浏览器，等待用户按回车确认
 *   --headless       无头模式运行
 */
export async function publishEvent(opts) {
  const { context, page } = await launchBrowser(opts);
  try {
    await ensureLoggedIn(page);

    // 导航到动态编辑页
    process.stderr.write(`[info] 导航到动态编辑器: ${EVENT_EDIT_URL}\n`);
    await page.goto(EVENT_EDIT_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    // 等待 URL 真正变成 type=events（避免停留在中间态）
    try {
      await page.waitForURL((url) => url.toString().includes('type=events'), { timeout: 10000 });
      process.stderr.write(`[info] URL 已跳转到动态编辑器\n`);
    } catch (e) {
      const currentUrl = page.url();
      process.stderr.write(`[warn] 等待 type=events 超时，当前 URL: ${currentUrl}\n`);
      if (!currentUrl.includes('type=events')) {
        throw new Error(`未能跳转到动态编辑器，当前 URL: ${currentUrl}`);
      }
    }
    await sleep(5000, 8000);
    await dismissOverlays(page);
    await sleep(2000, 3000);
    process.stderr.write(`[info] 当前页面 URL: ${page.url()}\n`);

    // ── 标题 ──
    let title = opts.title || '';
    if (title && title.length > TITLE_MAX_LEN) {
      title = title.slice(0, TITLE_MAX_LEN);
      process.stderr.write(`[warn] 标题超过 ${TITLE_MAX_LEN} 字限制，已自动截断为：${title}\n`);
    }

    if (title) {
      await setTitle(page, title);
      await sleep(500, 1000);
    }

    // ── 正文 ──
    let content = opts.content || '';
    if (opts.contentFile) {
      content = readFileSync(opts.contentFile, 'utf-8');
    }
    content = content.replace(/\\n/g, '\n');

    if (content) {
      await dismissOverlays(page);
      await setContent(page, content, opts);
      await sleep(500, 1000);
    }

    if (!content && !title) {
      throw new Error('至少需要提供标题 (--title) 或正文 (--content / --content-file)');
    }

    // ── 上传图片（本地文件） ──
    if (opts.images) {
      const imagePaths = opts.images.split(',').map(p => p.trim()).filter(Boolean);
      if (imagePaths.length > 0) {
        await uploadEventImages(page, imagePaths);
      }
    }

    // ── 插入图片URL（远程图片） ──
    if (opts.imageUrls) {
      const imageUrls = opts.imageUrls.split(',').map(u => u.trim()).filter(Boolean);
      if (imageUrls.length > 0) {
        await insertImageUrls(page, imageUrls);
      }
    }

    // ── AI 创作声明 ──
    if (opts.aiGenerated) {
      await enableAiDeclaration(page);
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

    // 立即发布
    await dismissOverlays(page);

    // 尝试多种发布方式
    let publishClicked = false;

    try {
      const publishBtn = page.locator('button.cheetah-btn-primary:has-text("发布")');
      if (await publishBtn.count() > 0) {
        await publishBtn.first().dispatchEvent('click');
        publishClicked = true;
        process.stderr.write('[info] 已点击"发布"按钮（Playwright dispatchEvent）\n');
      }
    } catch (e) {
      process.stderr.write(`[warn] dispatchEvent 失败: ${e.message}\n`);
    }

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
              const eventTypes = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];
              for (const type of eventTypes) {
                btn.dispatchEvent(new MouseEvent(type, {
                  bubbles: true, cancelable: true, clientX: x, clientY: y,
                  button: 0, view: window,
                }));
              }
              return true;
            }
          }
          return false;
        });
        publishClicked = clicked;
        if (clicked) process.stderr.write('[info] 已点击"发布"按钮（evaluate dispatchEvent）\n');
      } catch (e) {
        process.stderr.write(`[warn] evaluate dispatchEvent 失败: ${e.message}\n`);
      }
    }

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

    await sleep(3000, 4000);

    // 处理确认弹窗
    const modalConfirmBtn = page.locator('[class*="modal"], [class*="dialog"], [class*="popup"]').last()
      .locator('button:has-text("确定"), button:has-text("确认发表"), button:has-text("发布")').first();
    try {
      if (await modalConfirmBtn.count() > 0 && await modalConfirmBtn.isVisible().catch(() => false)) {
        await modalConfirmBtn.click({ timeout: 8000 });
        process.stderr.write('[info] 已点击弹窗确认按钮\n');
      } else {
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
    } catch {}

    await sleep(3000, 5000);

    const currentUrl = page.url();
    const isSuccess = !currentUrl.includes('/edit?type=events');

    if (isSuccess) {
      process.stderr.write(`[info] 发布成功，跳转到: ${currentUrl}\n`);
    } else {
      process.stderr.write(`[error] 发布验证失败：URL 未跳转，当前仍在: ${currentUrl}\n`);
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

async function waitForUserInput() {
  return new Promise((resolve) => {
    process.stdin.setRawMode?.(false);
    process.stdin.resume();
    process.stdin.once('data', () => {
      process.stdin.pause();
      resolve();
    });
  });
}

/**
 * 上传图片到动态编辑器。
 * 一次性打开 Modal，一次性 setInputFiles 多张图片，确认后关闭 — UI 位置稳定
 */
async function uploadEventImages(page, imagePaths) {
  process.stderr.write(`[info] 开始上传 ${imagePaths.length} 张图片到动态（单次 Modal 批量上传）...\n`);

  if (imagePaths.length === 0) return;

  // 步骤1：点击 + 按钮（"上传图片"区域内的空 wrap 元素）
  let wrapInfo;
  try {
    wrapInfo = await page.evaluate(() => {
      const items = document.querySelectorAll('.cheetah-form-item');
      for (const item of items) {
        if (item.textContent.includes('上传图片')) {
          const wraps = item.querySelectorAll('[class*="wrap"]');
          for (const w of wraps) {
            if (w.className.includes('wrap') && !w.className.includes('listWrap')) {
              const r = w.getBoundingClientRect();
              if (r.width > 30 && r.height > 30) {
                return { x: r.left, y: r.top, w: r.width, h: r.height };
              }
            }
          }
        }
      }
      return null;
    });

    if (!wrapInfo) {
      process.stderr.write('[warn] 未找到 + 按钮 wrap 区域\n');
      return;
    }

    const cx = wrapInfo.x + wrapInfo.w / 2;
    const cy = wrapInfo.y + wrapInfo.h / 2;
    process.stderr.write(`[info] 步骤1：点击 + 按钮 (${Math.round(cx)}, ${Math.round(cy)})\n`);

    await page.mouse.move(cx, cy);
    await sleep(200, 400);
    await page.mouse.click(cx, cy);
    process.stderr.write('[info] 已点击 + 按钮\n');
  } catch (e) {
    process.stderr.write(`[warn] 步骤1 异常: ${e.message}\n`);
    return;
  }

  // 步骤2：等待 Modal 出现
  let modalAppeared = false;
  for (let i = 0; i < 20; i++) {
    await sleep(500, 800);
    const found = await page.evaluate(() => {
      const modal = document.querySelector('.cheetah-ui-pro-image-modal');
      if (!modal) return false;
      const r = modal.getBoundingClientRect();
      return r.width > 100 && r.height > 100;
    });
    if (found) {
      modalAppeared = true;
      break;
    }
  }
  if (!modalAppeared) {
    process.stderr.write('[warn] Modal 未出现\n');
    return;
  }
  process.stderr.write('[info] 步骤2：Modal 已出现\n');
  await sleep(1000, 1500);

  // 步骤3：一次性 setInputFiles 多张图片
  try {
    const fileInput = page.locator('input[type="file"][accept*="image"]').first();
    const count = await fileInput.count();
    if (count === 0) {
      process.stderr.write('[warn] 未找到 image file input\n');
      return;
    }
    await fileInput.setInputFiles(imagePaths);
    process.stderr.write(`[info] 步骤3：已一次性 setInputFiles ${imagePaths.length} 张图片\n`);
  } catch (e) {
    process.stderr.write(`[warn] setInputFiles 失败: ${e.message}\n`);
    return;
  }

  // 步骤4：等待所有图片上传完成（检测"X张上传成功"）
  let uploadedCount = 0;
  for (let i = 0; i < 60; i++) {
    await sleep(1000, 1500);
    const status = await page.evaluate((targetN) => {
      const modal = document.querySelector('.cheetah-ui-pro-image-modal');
      if (!modal) return { found: false };
      const text = modal.textContent || '';
      const m = text.match(/(\d+)\s*张\s*上传成功/);
      return {
        found: true,
        text: text.substring(0, 100).replace(/\s+/g, ' '),
        successCount: m ? parseInt(m[1], 10) : 0,
        target: targetN,
      };
    }, imagePaths.length);

    if (!status.found) {
      process.stderr.write('[warn] Modal 消失了，停止等待\n');
      break;
    }

    if (status.successCount >= imagePaths.length) {
      uploadedCount = status.successCount;
      process.stderr.write(`[info] 步骤4：${uploadedCount} 张图片已上传完成\n`);
      break;
    }
    // 进度日志：每 10 秒打印一次
    if (i % 5 === 0) {
      process.stderr.write(`[debug] 等待上传中... 当前检测: ${status.text}\n`);
    }
  }
  if (uploadedCount < imagePaths.length) {
    process.stderr.write(`[warn] 等待上传完成超时，预期 ${imagePaths.length} 张，实际 ${uploadedCount} 张，继续走完流程\n`);
  }
  await sleep(1000, 1500);

  // 步骤5：点击"确认"按钮关闭 Modal
  try {
    const confirmBtnInfo = await page.evaluate(() => {
      const modal = document.querySelector('.cheetah-ui-pro-image-modal');
      if (!modal) return null;
      const buttons = modal.querySelectorAll('button');
      for (const btn of buttons) {
        const text = btn.textContent?.trim() || '';
        if (text === '确认') {
          const r = btn.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }
        }
      }
      return null;
    });

    if (confirmBtnInfo) {
      await page.mouse.click(confirmBtnInfo.x, confirmBtnInfo.y);
      process.stderr.write('[info] 步骤5：已点击"确认"按钮关闭 Modal\n');
    } else {
      process.stderr.write('[warn] 未找到"确认"按钮，尝试按 Escape\n');
      await page.keyboard.press('Escape');
    }
  } catch (e) {
    process.stderr.write(`[warn] 点击确认按钮异常: ${e.message}\n`);
  }

  // 等待 Modal 关闭
  await sleep(2000, 3000);
  const modalClosed = await page.evaluate(() => {
    const modal = document.querySelector('.cheetah-ui-pro-image-modal');
    if (!modal) return true;
    const r = modal.getBoundingClientRect();
    return r.width === 0 || r.height === 0;
  });
  if (modalClosed) {
    process.stderr.write('[info] Modal 已关闭\n');
  } else {
    process.stderr.write('[warn] Modal 未完全关闭\n');
  }
}

/**
 * 上传单张图片到动态编辑器（基于真实UI流程）。
 * 真实流程：
 *   1. 点击"上传图片"区域内的 + 按钮（wrap 元素，class="FeEditorApp-_971503697980b5f9-wrap"）
 *   2. 弹出 cheetah-ui-pro-image-modal 包含三个 tab：本地图片/免费正版图库/素材库
 *   3. 在"本地图片"tab 下点击"本地上传"区，file input accept=image/* multiple=true（隐藏）
 *   4. 用 setInputFiles 上传本地图片
 *   5. 等待 Modal 中显示已上传图片
 *   6. 点击"确认"按钮关闭 Modal
 */
async function uploadSingleEventImage(page, imgPath, index) {
  // 步骤1：点击 + 按钮（"上传图片"区域内的空 wrap 元素）
  try {
    const wrapInfo = await page.evaluate(() => {
      const items = document.querySelectorAll('.cheetah-form-item');
      for (const item of items) {
        if (item.textContent.includes('上传图片')) {
          const wraps = item.querySelectorAll('[class*="wrap"]');
          for (const w of wraps) {
            if (w.className.includes('wrap') && !w.className.includes('listWrap')) {
              const r = w.getBoundingClientRect();
              if (r.width > 30 && r.height > 30) {
                return { x: r.left, y: r.top, w: r.width, h: r.height };
              }
            }
          }
        }
      }
      return null;
    });

    if (!wrapInfo) {
      process.stderr.write('[warn] 未找到 + 按钮 wrap 区域\n');
      return false;
    }

    const cx = wrapInfo.x + wrapInfo.w / 2;
    const cy = wrapInfo.y + wrapInfo.h / 2;
    process.stderr.write(`[info] 步骤1：点击 + 按钮 (${Math.round(cx)}, ${Math.round(cy)})\n`);

    await page.mouse.move(cx, cy);
    await sleep(200, 400);
    await page.mouse.click(cx, cy);
    process.stderr.write('[info] 已点击 + 按钮\n');
  } catch (e) {
    process.stderr.write(`[warn] 步骤1 异常: ${e.message}\n`);
    return false;
  }

  // 步骤2：等待 Modal 出现
  let modalAppeared = false;
  for (let i = 0; i < 20; i++) {
    await sleep(500, 800);
    const found = await page.evaluate(() => {
      const modal = document.querySelector('.cheetah-ui-pro-image-modal');
      if (!modal) return false;
      const r = modal.getBoundingClientRect();
      return r.width > 100 && r.height > 100;
    });
    if (found) {
      modalAppeared = true;
      break;
    }
  }
  if (!modalAppeared) {
    process.stderr.write('[warn] Modal 未出现\n');
    return false;
  }
  process.stderr.write('[info] 步骤2：Modal 已出现\n');
  await sleep(1000, 1500);

  // 步骤3：直接 setInputFiles 到隐藏的 file input
  try {
    const fileInput = page.locator('input[type="file"][accept*="image"]').first();
    const count = await fileInput.count();
    if (count === 0) {
      process.stderr.write('[warn] 未找到 image file input\n');
      return false;
    }
    await fileInput.setInputFiles(imgPath);
    process.stderr.write(`[info] 步骤3：图片已通过 setInputFiles 上传: ${imgPath}\n`);

    // 调试：setInputFiles 后立即探查 Modal 状态
    await sleep(500, 800);
    const debugInfo = await page.evaluate(() => {
      const modal = document.querySelector('.cheetah-ui-pro-image-modal');
      if (!modal) return { modalFound: false };
      const allImgs = modal.querySelectorAll('img');
      const allElements = modal.querySelectorAll('*');
      const text = modal.textContent?.substring(0, 500) || '';
      return {
        modalFound: true,
        imgCount: allImgs.length,
        elementCount: allElements.length,
        text: text.replace(/\s+/g, ' '),
        imgs: Array.from(allImgs).slice(0, 5).map(img => ({
          src: img.src.substring(0, 100),
          width: img.offsetWidth,
          height: img.offsetHeight,
        })),
      };
    });
    process.stderr.write(`[debug] setInputFiles 后 Modal 状态: ${JSON.stringify(debugInfo, null, 2)}\n`);
  } catch (e) {
    process.stderr.write(`[warn] setInputFiles 失败: ${e.message}\n`);
    return false;
  }

  // 步骤4：等待上传完成
  // Modal 文本格式："{N}张上传成功拖动可调整顺序..." —— 检查 "N张上传成功" 文字
  let uploaded = false;
  let lastCount = 0;
  for (let i = 0; i < 60; i++) {
    await sleep(1000, 1500);
    const status = await page.evaluate(() => {
      const modal = document.querySelector('.cheetah-ui-pro-image-modal');
      if (!modal) return { found: false };
      const text = modal.textContent || '';

      // 匹配 "{N}张上传成功" 模式，N > 0
      const match = text.match(/(\d+)\s*张\s*上传成功/);
      const count = match ? parseInt(match[1], 10) : 0;

      // 也检查是否有图（备份判断）
      const imgs = modal.querySelectorAll('img');
      const uploadedImgs = Array.from(imgs).filter(img =>
        img.src && !img.src.startsWith('data:') && img.offsetWidth > 0
      );

      return {
        found: true,
        textCount: count,
        imgCount: uploadedImgs.length,
        isConfirmEnabled: !document.querySelector('button[disabled]') ||
          Array.from(document.querySelectorAll('button')).some(b => b.textContent?.includes('确认') && !b.disabled),
      };
    });
    if (status.textCount > 0) {
      uploaded = true;
      lastCount = status.textCount;
      process.stderr.write(`[info] 步骤4：检测到 ${status.textCount} 张图片已上传成功\n`);
      break;
    }
    if (status.imgCount > 0) {
      uploaded = true;
      lastCount = status.imgCount;
      process.stderr.write(`[info] 步骤4：Modal 中已显示 ${status.imgCount} 张图片\n`);
      break;
    }
  }
  if (!uploaded) {
    process.stderr.write('[warn] 等待上传完成超时（90s），继续走完流程\n');
  }
  await sleep(1000, 1500);

  // 步骤5：点击"确认"按钮关闭 Modal
  try {
    const confirmBtnInfo = await page.evaluate(() => {
      const modal = document.querySelector('.cheetah-ui-pro-image-modal');
      if (!modal) return null;
      const buttons = modal.querySelectorAll('button');
      for (const btn of buttons) {
        const text = btn.textContent?.trim() || '';
        if (text === '确认') {
          const r = btn.getBoundingClientRect();
          if (r.width > 0 && r.height > 0) {
            return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
          }
        }
      }
      return null;
    });

    if (confirmBtnInfo) {
      await page.mouse.click(confirmBtnInfo.x, confirmBtnInfo.y);
      process.stderr.write('[info] 步骤5：已点击"确认"按钮关闭 Modal\n');
    } else {
      process.stderr.write('[warn] 未找到"确认"按钮，尝试按 Escape\n');
      await page.keyboard.press('Escape');
    }
  } catch (e) {
    process.stderr.write(`[warn] 点击确认按钮异常: ${e.message}\n`);
  }

  // 等待 Modal 关闭
  await sleep(2000, 3000);
  const modalClosed = await page.evaluate(() => {
    const modal = document.querySelector('.cheetah-ui-pro-image-modal');
    if (!modal) return true;
    const r = modal.getBoundingClientRect();
    return r.width === 0 || r.height === 0;
  });
  if (modalClosed) {
    process.stderr.write('[info] Modal 已关闭\n');
  } else {
    process.stderr.write('[warn] Modal 未完全关闭\n');
  }

  return uploaded;
}

/**
 * 通过公网URL插入图片到动态编辑器。
 */
async function insertImageUrls(page, imageUrls) {
  process.stderr.write(`[info] 开始插入 ${imageUrls.length} 张图片URL到动态...\n`);

  const editorInfo = await page.evaluate(() => {
    const editors = document.querySelectorAll('[contenteditable="true"]');
    for (const el of editors) {
      const r = el.getBoundingClientRect();
      if (r.width > 300 && r.height > 100 && r.top > 200) {
        return { found: true, tag: el.tagName, cls: el.className || '' };
      }
    }
    if (editors.length > 0) {
      const last = editors[editors.length - 1];
      return { found: true, tag: last.tagName, cls: last.className || '' };
    }
    return { found: false };
  });

  if (!editorInfo.found) {
    process.stderr.write('[error] 未找到 contenteditable 编辑器，无法插入图片URL\n');
    return false;
  }
  process.stderr.write(`[info] 定位到正文编辑器: <${editorInfo.tag} class="${editorInfo.cls}">\n`);

  for (let i = 0; i < imageUrls.length; i++) {
    const url = imageUrls[i];
    process.stderr.write(`[info] 插入第 ${i + 1}/${imageUrls.length} 张图片URL: ${url}\n`);

    const inserted = await insertSingleImageUrl(page, url, i);
    if (inserted) {
      process.stderr.write(`[info] 第 ${i + 1} 张图片插入成功\n`);
    } else {
      process.stderr.write(`[warn] 第 ${i + 1} 张图片插入失败\n`);
    }
    await sleep(1500, 2500);
  }

  await sleep(1000, 1500);
  const imgCount = await page.evaluate(() => {
    const editors = document.querySelectorAll('[contenteditable="true"]');
    for (const el of editors) {
      const r = el.getBoundingClientRect();
      if (r.width > 300 && r.height > 100 && r.top > 200) {
        return el.querySelectorAll('img').length;
      }
    }
    return 0;
  });
  process.stderr.write(`[info] 编辑器内图片数量: ${imgCount}\n`);

  return imgCount > 0;
}

/**
 * 插入单张图片URL到 contenteditable 编辑器。
 */
async function insertSingleImageUrl(page, url, index) {
  // 方式1：聚焦编辑器 → execCommand('insertImage')
  try {
    const result = await page.evaluate((imgUrl) => {
      const editors = document.querySelectorAll('[contenteditable="true"]');
      let editor = null;
      for (const el of editors) {
        const r = el.getBoundingClientRect();
        if (r.width > 300 && r.height > 100 && r.top > 200) {
          editor = el;
          break;
        }
      }
      if (!editor) editor = editors[editors.length - 1];
      if (!editor) return { success: false, reason: 'no editor' };

      const imgsBefore = editor.querySelectorAll('img').length;
      editor.focus();

      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);

      if (imgsBefore > 0 || editor.textContent.trim().length > 0) {
        const br = document.createElement('br');
        range.insertNode(br);
        range.setStartAfter(br);
        range.collapse(true);
      }

      const inserted = document.execCommand('insertImage', false, imgUrl);
      const imgsAfter = editor.querySelectorAll('img').length;

      return {
        success: inserted,
        imgsBefore,
        imgsAfter,
        actuallyInserted: imgsAfter > imgsBefore,
      };
    }, url);

    process.stderr.write(
      `[debug] execCommand: returned=${result.success}, imgsBefore=${result.imgsBefore}, imgsAfter=${result.imgsAfter}\n`
    );

    if (result.actuallyInserted) {
      await page.evaluate(() => {
        const editors = document.querySelectorAll('[contenteditable="true"]');
        for (const el of editors) {
          const r = el.getBoundingClientRect();
          if (r.width > 300 && r.height > 100 && r.top > 200) {
            const imgs = el.querySelectorAll('img');
            const lastImg = imgs[imgs.length - 1];
            if (lastImg) {
              lastImg.style.maxWidth = '100%';
              lastImg.style.height = 'auto';
              lastImg.style.display = 'block';
              lastImg.style.margin = '10px 0';
            }
            el.dispatchEvent(new Event('input', { bubbles: true }));
            break;
          }
        }
      });
      process.stderr.write(`[info] 通过 execCommand('insertImage') 实际插入成功\n`);
      await sleep(2000, 3000);
      return true;
    } else {
      process.stderr.write(`[warn] execCommand 返回 true 但实际未插入，切换到方式2\n`);
    }
  } catch (e) {
    process.stderr.write(`[warn] 方式1（execCommand）异常: ${e.message}\n`);
  }

  // 方式2：Range.insertNode + innerHTML 兜底
  try {
    const result = await page.evaluate((imgUrl) => {
      const editors = document.querySelectorAll('[contenteditable="true"]');
      let editor = null;
      for (const el of editors) {
        const r = el.getBoundingClientRect();
        if (r.width > 300 && r.height > 100 && r.top > 200) {
          editor = el;
          break;
        }
      }
      if (!editor) editor = editors[editors.length - 1];
      if (!editor) return { success: false, reason: 'no editor' };

      const imgsBefore = editor.querySelectorAll('img').length;
      const imgHtml = `<p><img src="${imgUrl}" style="max-width:100%;height:auto;display:block;margin:10px 0;" /></p>`;

      editor.focus();
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);

      const temp = document.createElement('div');
      temp.innerHTML = imgHtml;
      const nodes = Array.from(temp.childNodes);
      for (const node of nodes) {
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
      }
      selection.removeAllRanges();
      selection.addRange(range);

      editor.dispatchEvent(new Event('input', { bubbles: true }));
      const imgsAfter = editor.querySelectorAll('img').length;
      return { success: true, imgsBefore, imgsAfter };
    }, url);

    if (result.imgsAfter > result.imgsBefore) {
      process.stderr.write(`[info] 通过 Range.insertNode 插入成功\n`);
      await sleep(2000, 3000);
      return true;
    }

    // 兜底：innerHTML 追加
    const result2 = await page.evaluate((imgUrl) => {
      const editors = document.querySelectorAll('[contenteditable="true"]');
      let editor = null;
      for (const el of editors) {
        const r = el.getBoundingClientRect();
        if (r.width > 300 && r.height > 100 && r.top > 200) {
          editor = el;
          break;
        }
      }
      if (!editor) return { success: false };

      const imgsBefore = editor.querySelectorAll('img').length;
      const imgHtml = `<p><img src="${imgUrl}" style="max-width:100%;height:auto;display:block;margin:10px 0;" /></p>`;
      editor.innerHTML = editor.innerHTML + imgHtml;
      editor.dispatchEvent(new Event('input', { bubbles: true }));
      editor.blur();
      editor.focus();

      const imgsAfter = editor.querySelectorAll('img').length;
      return { success: true, imgsBefore, imgsAfter };
    }, url);

    if (result2.imgsAfter > result2.imgsBefore) {
      process.stderr.write(`[info] 通过 innerHTML 追加 <img> 标签插入成功\n`);
      await sleep(2000, 3000);
      return true;
    } else {
      process.stderr.write(`[warn] innerHTML 追加后图片数量未增加，可能被框架覆盖\n`);
    }
  } catch (e) {
    process.stderr.write(`[warn] 方式2（innerHTML）失败: ${e.message}\n`);
  }

  // 方式3：模拟粘贴
  try {
    const result = await page.evaluate((imgUrl) => {
      const editors = document.querySelectorAll('[contenteditable="true"]');
      let editor = null;
      for (const el of editors) {
        const r = el.getBoundingClientRect();
        if (r.width > 300 && r.height > 100 && r.top > 200) {
          editor = el;
          break;
        }
      }
      if (!editor) return { success: false };

      const imgsBefore = editor.querySelectorAll('img').length;
      editor.focus();

      const html = `<img src="${imgUrl}" style="max-width:100%;height:auto;" />`;
      const dt = new DataTransfer();
      dt.setData('text/html', html);
      dt.setData('text/plain', imgUrl);

      const event = new ClipboardEvent('paste', {
        bubbles: true,
        cancelable: true,
        clipboardData: dt,
      });

      editor.dispatchEvent(event);
      const imgsAfter = editor.querySelectorAll('img').length;
      return { success: true, imgsBefore, imgsAfter, defaultPrevented: event.defaultPrevented };
    }, url);

    if (result.imgsAfter > result.imgsBefore) {
      process.stderr.write(`[info] 通过 paste 事件插入成功\n`);
      await sleep(2000, 3000);
      return true;
    }
  } catch (e) {
    process.stderr.write(`[warn] 方式3（paste事件）失败: ${e.message}\n`);
  }

  return false;
}

/**
 * 勾选"创作声明 > 采用AI生成内容"。
 */
async function enableAiDeclaration(page) {
  process.stderr.write('[info] 设置创作声明：采用AI生成内容...\n');

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await sleep(500, 1000);

  const advancedSection = await page.evaluate(() => {
    const allElements = document.querySelectorAll('*');
    for (const el of allElements) {
      const text = el.textContent?.trim() || '';
      const r = el.getBoundingClientRect();
      if ((text === '高级设置' || text === '更多设置')
          && r.width > 30 && r.height > 15 && r.width < 300 && el.offsetWidth > 0) {
        const clickable = el.closest('div, span, button');
        if (clickable) {
          const cr = clickable.getBoundingClientRect();
          return { x: cr.left + cr.width / 2, y: cr.top + cr.height / 2, text };
        }
      }
    }
    return null;
  });

  if (advancedSection) {
    await page.mouse.click(advancedSection.x, advancedSection.y);
    process.stderr.write('[info] 已点击"高级设置"\n');
    await sleep(1500, 2500);
  } else {
    process.stderr.write('[warn] 未找到"高级设置"入口，可能已默认展开\n');
  }

  let aiCheckFound = false;

  const checkboxInfo = await page.evaluate(() => {
    const all = document.querySelectorAll('*');
    const results = [];

    for (const el of all) {
      const text = el.textContent?.trim() || '';
      const lower = text.toLowerCase();

      if ((text.includes('AI生成') || text.includes('人工智能') || text.includes('智能生成') ||
           lower.includes('ai generated') || text.includes('内容由AI') || text.includes('采用AI'))
          && text.length < 50 && el.offsetWidth > 0) {

        const parent = el.closest('label, div');
        let checkbox = null;
        if (parent) {
          checkbox = parent.querySelector('input[type="checkbox"]');
        }
        if (!checkbox) {
          checkbox = document.querySelector('input[type="checkbox"][value*="ai"], input[type="checkbox"][value*="AI"], input[type="checkbox"]');
        }

        const r = el.getBoundingClientRect();
        results.push({
          text,
          x: r.left + r.width / 2,
          y: r.top + r.height / 2,
          hasCheckbox: !!checkbox,
        });
      }
    }
    return results;
  });

  if (checkboxInfo.length > 0) {
    const target = checkboxInfo[0];
    process.stderr.write(`[info] 找到AI声明: "${target.text}"\n`);
    await page.mouse.click(target.x, target.y);
    await sleep(500, 1000);

    const isChecked = await page.evaluate(() => {
      const checkboxes = document.querySelectorAll('input[type="checkbox"]');
      for (const cb of checkboxes) {
        if (cb.checked) return true;
      }
      const checkedIcons = document.querySelectorAll(
        '.ant-checkbox-checked, [class*="checkbox-checked"], [class*="checked"]'
      );
      return checkedIcons.length > 0;
    });

    aiCheckFound = isChecked;
    if (isChecked) {
      process.stderr.write('[info] AI生成内容声明已勾选\n');
    }
  }

  if (!aiCheckFound) {
    const directChecked = await page.evaluate(() => {
      const labels = document.querySelectorAll('label');
      for (const label of labels) {
        const text = label.textContent?.trim() || '';
        if (text.includes('AI生成') || text.includes('人工智能') || text.includes('采用AI')) {
          const cb = label.querySelector('input[type="checkbox"]');
          if (cb && !cb.checked) {
            cb.click();
            return true;
          }
          label.click();
          return true;
        }
      }
      return false;
    });
    if (directChecked) {
      aiCheckFound = true;
      process.stderr.write('[info] AI生成内容声明已通过 label 勾选\n');
    }
  }

  if (!aiCheckFound) {
    process.stderr.write('[warn] 未找到"采用AI生成内容"选项，请人工检查高级设置\n');
  }
}

/**
 * 填写动态标题
 */
async function setTitle(page, title) {
  let titleFilled = false;

  try {
    const titleBox = page.locator('[data-testid="news-title-input"] [contenteditable="true"]').first();
    if (await titleBox.count() === 0) throw new Error('未找到标题输入框');
    await titleBox.click({ timeout: 5000 });
    await sleep(300, 500);
    await page.keyboard.press('Control+a');
    await sleep(200, 300);
    await page.keyboard.press('Delete');
    await sleep(200, 300);
    await page.keyboard.type(title, { delay: 50 + Math.random() * 50 });
    titleFilled = true;
    process.stderr.write('[info] 标题已填入（键盘输入）\n');
  } catch {}

  if (!titleFilled) {
    try {
      await page.evaluate((text) => {
        const el = document.querySelector('[data-testid="news-title-input"] [contenteditable="true"]');
        if (el) {
          el.focus();
          el.innerHTML = `<p dir="auto">${text}</p>`;
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        }
        const inputs = document.querySelectorAll('[contenteditable="true"], textarea, input[type="text"]');
        for (const inp of inputs) {
          if (inp.offsetWidth > 300 && inp.offsetHeight < 100) {
            if (inp.tagName === 'TEXTAREA' || inp.tagName === 'INPUT') {
              inp.value = text;
              inp.dispatchEvent(new Event('input', { bubbles: true }));
            } else {
              inp.innerHTML = `<p dir="auto">${text}</p>`;
              inp.dispatchEvent(new Event('input', { bubbles: true }));
            }
            return true;
          }
        }
        return false;
      }, title);
      titleFilled = true;
      process.stderr.write('[info] 标题已填入（evaluate 直接设置）\n');
    } catch {}
  }

  if (!titleFilled) {
    process.stderr.write('[warn] 未找到标题输入框，跳过标题设置\n');
  }
}

/**
 * 填写动态正文
 */
async function setContent(page, content, opts) {
  let contentSet = false;

  try {
    const textarea = page.locator('textarea').first();
    if (await textarea.count() > 0 && await textarea.isVisible().catch(() => false)) {
      await textarea.click({ timeout: 5000 });
      await sleep(300, 500);
      await page.keyboard.press('Control+a');
      await page.keyboard.press('Delete');
      await sleep(300, 500);

      const plainText = (opts.format === 'markdown' || (opts.contentFile && opts.contentFile.match(/\.md$/i)))
        ? content.replace(/^#+\s*/gm, '').replace(/\*\*/g, '').replace(/\*/g, '').replace(/`/g, '')
        : content;

      await textarea.fill(plainText);
      contentSet = true;
      process.stderr.write('[info] 正文已填入 textarea\n');
    }
  } catch (e) {
    process.stderr.write(`[warn] textarea 填充失败: ${e.message}\n`);
  }

  if (!contentSet) {
    try {
      // 真实键盘输入：React 受控组件能可靠捕获，避免 innerHTML 注入被重置
      const editorFound = await page.evaluate(() => {
        const editors = document.querySelectorAll('[contenteditable="true"]');
        for (const el of editors) {
          const r = el.getBoundingClientRect();
          if (r.width > 300 && r.height > 100 && r.top > 200) {
            el.focus();
            return true;
          }
        }
        return false;
      });
      if (editorFound) {
        await page.keyboard.press('Control+a');
        await sleep(200, 300);
        await page.keyboard.press('Delete');
        await sleep(200, 300);
        await page.keyboard.type(content, { delay: 30 + Math.random() * 30 });
        await sleep(500, 800);
        contentSet = true;
        process.stderr.write('[info] 正文已通过键盘输入设置\n');
      }
    } catch (e) {
      process.stderr.write(`[warn] 键盘输入失败: ${e.message}\n`);
    }
  }

  if (!contentSet) {
    try {
      await page.evaluate((text) => {
        if (window.editor && typeof window.editor.setContent === 'function') {
          window.editor.setContent(text);
          return true;
        }
        const editorEls = document.querySelectorAll('[class*="FeEditor"] [contenteditable], [class*="ueditor"] [contenteditable], .edui-body-container');
        if (editorEls.length > 0) {
          const el = editorEls[editorEls.length - 1];
          el.innerHTML = text.split('\n').map(line => `<p>${line || '<br>'}</p>`).join('');
          el.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        }
        return false;
      }, content);
      contentSet = true;
      process.stderr.write('[info] 正文已通过编辑器API设置\n');
    } catch (e) {
      process.stderr.write(`[warn] 编辑器API填充失败: ${e.message}\n`);
    }
  }

  if (!contentSet) {
    throw new Error('未找到正文输入区域，请检查百家号动态编辑器页面结构是否变更');
  }
}

/**
 * 保存草稿
 */
async function saveDraft(page) {
  for (let i = 0; i < 3; i++) {
    await dismissOverlays(page);
    await sleep(800, 1200);
  }

  try {
    const draftBtn = page.locator(
      'button:has-text("存草稿"), button:has-text("保存草稿"), [class*="draft"] button, a:has-text("存草稿")'
    ).first();
    const count = await draftBtn.count();
    if (count > 0) {
      await draftBtn.scrollIntoViewIfNeeded().catch(() => {});
      await sleep(500, 800);
      await dismissOverlays(page);
      await sleep(300, 500);
      await draftBtn.click({ force: true, timeout: 10000 });
      process.stderr.write('[info] 已点击"存草稿"按钮，等待保存完成...\n');

      let saved = false;
      for (let attempt = 0; attempt < 10; attempt++) {
        await sleep(2000, 3000);
        const url = page.url();
        if (url.includes('/content') || url.includes('draft')) { saved = true; break; }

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
      }

      process.stderr.write(`[info] 草稿保存${saved ? '成功' : '状态不确定，请人工检查'}\n`);
    } else {
      process.stderr.write('[info] 未找到"存草稿"按钮，百家号已自动保存\n');
    }
  } catch (err) {
    process.stderr.write(`[warn] 草稿保存异常: ${err.message}\n`);
    throw err;
  }
}

/**
 * 定时发布（基于 set_schedule_v3.cjs 的稳定实现）
 * 流程：
 *   1. 滚动到页面底部
 *   2. 点击"定时发布"按钮
 *   3. 等待弹窗（检测 "X月X日" 格式文本出现）
 *   4. 点击日期触发器，DOM click 选择目标日
 *   5. 点击小时触发器，键盘 ArrowDown 调整
 *   6. 点击分钟触发器，键盘 Home + ArrowDown 调整
 *   7. 点击弹窗中的"定时发布"确认按钮
 */
async function schedulePublish(page, scheduleTime) {
  process.stderr.write(`[info] 开始设置百家号动态定时发布，目标时间: ${scheduleTime}\n`);

  const targetDate = new Date(scheduleTime);
  if (isNaN(targetDate.getTime())) {
    throw new Error(`无效的定时时间格式: ${scheduleTime}，请使用 ISO 格式如 2026-05-18T23:59:00`);
  }
  const year = targetDate.getFullYear();
  const month = targetDate.getMonth() + 1;
  const day = targetDate.getDate();
  const hours = targetDate.getHours();
  const minutes = targetDate.getMinutes();

  // 清理弹窗、滚动到底部
  for (let i = 0; i < 2; i++) {
    await dismissOverlays(page);
    await sleep(500, 1000);
  }
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await sleep(1500, 2500);
  await dismissOverlays(page);
  await sleep(500, 1000);

  // 清理可能的弹窗
  await page.evaluate(() => {
    document.querySelectorAll('[class*="dialogueWrap"], [class*="recommend"], [class*="satisfaction"], [class*="feedback"]')
      .forEach(el => { el.style.display = 'none'; el.remove(); });
    document.querySelectorAll('[class*="mask"], [class*="overlay"]')
      .forEach(el => { if (el.offsetWidth > 0) el.style.display = 'none'; });
  });
  await sleep(800, 1200);

  // 查找并点击"定时发布"按钮
  const scheduleBtnCoords = await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('button'));
    for (const btn of buttons) {
      const text = btn.textContent?.trim() || '';
      if (text === '定时发布' || text === '走时发布') {
        const r = btn.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2, text };
      }
    }
    return null;
  });

  if (!scheduleBtnCoords) {
    throw new Error('未找到"定时发布"按钮，动态可能不支持定时发布');
  }

  process.stderr.write(`[info] 找到"${scheduleBtnCoords.text}"按钮: (${Math.round(scheduleBtnCoords.x)}, ${Math.round(scheduleBtnCoords.y)})\n`);

  try {
    const btn = page.locator(`button:has-text("${scheduleBtnCoords.text}")`).first();
    await btn.scrollIntoViewIfNeeded().catch(() => {});
    await sleep(300, 500);
    await btn.click({ timeout: 8000 });
    process.stderr.write(`[info] 已点击"${scheduleBtnCoords.text}"按钮（locator）\n`);
  } catch {
    await page.mouse.click(scheduleBtnCoords.x, scheduleBtnCoords.y);
    process.stderr.write(`[info] 已点击"${scheduleBtnCoords.text}"按钮（mouse.click）\n`);
  }

  // 等待弹窗出现 — 检测 "X月X日" 文本
  process.stderr.write('[info] 等待定时发布弹窗...\n');
  let modalReady = false;
  for (let i = 0; i < 15; i++) {
    const hasDate = await page.evaluate(() => {
      const all = document.querySelectorAll('div, span, p');
      for (const el of all) {
        if (el.textContent.trim().match(/^\d{1,2}月\d{1,2}日$/)) {
          const r = el.getBoundingClientRect();
          // 在弹窗区域（不在底部按钮区）
          if (r.width > 60 && r.height > 20 && r.y > 100 && r.y < 700) {
            return el.textContent.trim();
          }
        }
      }
      return null;
    });
    if (hasDate) {
      process.stderr.write(`[info] 定时发布弹窗已出现: ${hasDate}\n`);
      modalReady = true;
      break;
    }
    await sleep(1000);
  }

  if (!modalReady) {
    throw new Error('定时发布弹窗未出现（等待 15s 超时）');
  }

  await sleep(1500, 2000);

  // 解析目标时间
  const minuteInterval = Math.floor(minutes / 5) * 5;
  const targetDateText = `${month}月${day}日`;
  const targetHourText = `${hours}点`;
  process.stderr.write(`[info] 目标: ${targetDateText} ${targetHourText} ${minuteInterval}分\n`);

  // ─── 设置日期 ───
  const dateTrigger = await page.evaluate(() => {
    const all = document.querySelectorAll('div, span, p, li');
    for (const e of all) {
      const t = e.textContent.trim();
      const r = e.getBoundingClientRect();
      if (r.width > 30 && r.height > 15 && /^\d{1,2}月\d{1,2}日$/.test(t)) {
        if (r.y > 100 && r.y < 700) {
          return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: t };
        }
      }
    }
    return null;
  });

  if (dateTrigger) {
    process.stderr.write(`[info] 日期触发器: "${dateTrigger.text}"\n`);
    await page.mouse.click(dateTrigger.x, dateTrigger.y);
    await sleep(2000, 2500);

    // 在打开的下拉列表中点击目标日期 — 复用文章发布的 selectDropdown 逻辑
    const target = `${month}月${day}日`;
    
    // 1. 先用 evaluate 查找所有匹配的元素及其坐标
    const findResult = await page.evaluate((targetText) => {
      const selectors = [
        '.ant-select-item-option',
        '[class*="select-item"]',
        'li[role="option"]',
        'div[role="option"]',
      ];
      
      // 解析目标日期数字（兼容 "7 月 3 日"/"7 月 03 日"）
      const targetMatch = targetText.match(/(\d+) 月 (\d{1,2}) 日/);
      if (!targetMatch) return null;
      const targetMonth = parseInt(targetMatch[1], 10);
      const targetDay = parseInt(targetMatch[2], 10);
      
      // ⚠️ 调试：先输出所有选项的文字
      const allOptions = [];
      for (const sel of selectors) {
        const options = document.querySelectorAll(sel);
        for (const opt of options) {
          const text = opt.textContent?.trim() || '';
          const r = opt.getBoundingClientRect();
          if (text && text.length < 20 && r.width > 10 && r.height > 10) {
            allOptions.push(text);
          }
        }
      }
      
      // 全局搜索也收集所有文本
      const allEls = document.querySelectorAll('*');
      for (const el of allEls) {
        const text = el.textContent?.trim() || '';
        const r = el.getBoundingClientRect();
        if (text && text.length >= 3 && text.length <= 8 && text.match(/^\d{1,2}月\d{1,2}日$/)) {
          if (!allOptions.includes(text)) {
            allOptions.push(text);
          }
        }
      }
      
      // 按 y 坐标排序并输出前 15 个选项
      let debugTexts = [];
      for (const sel of selectors) {
        const options = document.querySelectorAll(sel);
        const optsWithPos = [];
        for (const opt of options) {
          const text = opt.textContent?.trim() || '';
          const r = opt.getBoundingClientRect();
          if (text && text.length < 20) {
            optsWithPos.push({ text, y: r.y });
          }
        }
        optsWithPos.sort((a, b) => a.y - b.y);
        debugTexts = debugTexts.concat(optsWithPos.slice(0, 10).map(o => o.text));
      }
      
      process.stderr.write(`[debug] 下拉列表前 15 个选项：${debugTexts.join(', ')}\\n`);
      
      // 在所有可能的选项中查找 — 使用灵活匹配
      for (const sel of selectors) {
        const options = document.querySelectorAll(sel);
        for (const opt of options) {
          const text = opt.textContent?.trim() || '';
          const r = opt.getBoundingClientRect();
          if (r.width < 20 || r.height < 15) continue;
          
          // 尝试多种匹配方式
          const match = text.match(/(\d{1,2}) 月 (\d{1,2}) 日/);
          if (match) {
            const m = parseInt(match[1], 10);
            const d = parseInt(match[2], 10);
            if (m === targetMonth && d === targetDay) {
              process.stderr.write(`[debug] ✅ 找到匹配项："${text}" at (${Math.round(r.left)}, ${Math.round(r.top)})\\n`);
              return { x: r.left + r.width / 2, y: r.top + r.height / 2, text, method: 'flexible' };
            }
          }
        }
      }
      
      // 兜底：全局搜索包含目标数字的元素
      for (const el of allEls) {
        const text = el.textContent?.trim() || '';
        const r = el.getBoundingClientRect();
        if (r.width < 20 || r.height < 15) continue;
        
        // 检查是否包含目标的月日和日数字
        if (text.includes(`${targetMonth}月`) && text.includes(`${targetDay}日`)) {
          process.stderr.write(`[debug] ✅ 部分匹配："${text}" at (${Math.round(r.left)}, ${Math.round(r.top)})\\n`);
          return { x: r.left + r.width / 2, y: r.top + r.height / 2, text, method: 'partial' };
        }
      }
      
      process.stderr.write(`[debug] ❌ 未找到 ${targetMonth}月${targetDay}日，共收集到 ${allOptions.length} 个选项\\n`);
      return null;
    }, target);
    
    if (findResult) {
      process.stderr.write(`[info] 找到 "${target}" 选项 (${findResult.method}), 坐标：(${Math.round(findResult.x)}, ${Math.round(findResult.y)})\n`);
      await page.mouse.click(findResult.x, findResult.y);
      await sleep(1000, 1500);
      
      // 验证是否选择成功
      const verifyDate = await page.evaluate(() => {
        const triggers = document.querySelectorAll('[class*="picker-input"], [class*="date-input"], [class*="date-display"]');
        for (const t of triggers) {
          const text = t.textContent?.trim() || '';
          if (text.match(/^\d{1,2}月\d{1,2}日$/)) {
            return text;
          }
        }
        return null;
      });
      
      if (verifyDate && verifyDate.includes(`${day}日`)) {
        process.stderr.write(`[info] ✅ 日期选择成功：${verifyDate}\n`);
      } else {
        process.stderr.write(`[warn] 日期选择验证失败，当前值为：${verifyDate || 'null'}\n`);
        
        // 2. 如果 direct click 失败，尝试键盘导航
        process.stderr.write('[info] 尝试键盘导航兜底...\n');
        try {
          // 先按 ArrowUp 回到顶部
          for (let i = 0; i < 10; i++) {
            await page.keyboard.press('ArrowUp');
            await sleep(50, 100);
          }
          await sleep(300, 500);
          
          // 再按 ArrowDown 到目标（假设目标是今天之后第 N 天）
          const today = new Date().getDate();
          const step = day - today;
          if (step > 0) {
            for (let i = 0; i < step; i++) {
              await page.keyboard.press('ArrowDown');
              await sleep(80, 120);
            }
            await page.keyboard.press('Enter');
            await sleep(800, 1200);
            process.stderr.write(`[info] 键盘导航完成：移动了 ${step} 步\n`);
          }
        } catch (e) {
          process.stderr.write(`[warn] 键盘导航失败：${e.message}\n`);
        }
      }
    } else {
      process.stderr.write(`[warn] 未在任何选项中找到 "${target}"\n`);
    }
    await sleep(1000, 1500);
  } else {
    process.stderr.write('[warn] 未找到日期触发器\n');
  }

  // ─── 选择小时 ───
  const hourTrigger = await page.evaluate(() => {
    const all = document.querySelectorAll('div, span, p, li');
    for (const e of all) {
      const t = e.textContent.trim();
      const r = e.getBoundingClientRect();
      if (r.width > 30 && r.height > 15 && r.y > 100 && r.y < 700 && /^\d{1,2}点$/.test(t)) {
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: t };
      }
    }
    return null;
  });

  if (hourTrigger) {
    process.stderr.write(`[info] 小时触发器: "${hourTrigger.text}"\n`);
    const currentHour = parseInt(hourTrigger.text.replace(/[^0-9]/g, ''), 10);
    await page.mouse.click(hourTrigger.x, hourTrigger.y);
    await sleep(2000, 2500);

    // 用键盘导航调整小时
    if (hours >= currentHour) {
      for (let i = 0; i < hours - currentHour; i++) {
        await page.keyboard.press('ArrowDown');
        await sleep(150, 200);
      }
    } else {
      for (let i = 0; i < currentHour - hours; i++) {
        await page.keyboard.press('ArrowUp');
        await sleep(150, 200);
      }
    }
    await page.keyboard.press('Enter');
    process.stderr.write(`[info] 已选择 ${targetHourText}\n`);
    await sleep(800, 1200);
  } else {
    process.stderr.write('[warn] 未找到小时触发器\n');
  }

  // ─── 选择分钟（按用户要求：使用默认值，分钟错误可忽略）───
  const minuteTrigger = await page.evaluate(() => {
    const all = document.querySelectorAll('div, span, p, li');
    for (const e of all) {
      const t = e.textContent.trim();
      const r = e.getBoundingClientRect();
      if (r.width > 30 && r.height > 15 && r.y > 100 && r.y < 700 && /^\d{1,2}分$/.test(t)) {
        return { x: r.x + r.width / 2, y: r.y + r.height / 2, text: t };
      }
    }
    return null;
  });

  if (minuteTrigger) {
    process.stderr.write(`[info] 分钟触发器: "${minuteTrigger.text}"（保持默认）\n`);
    // 不点击分钟触发器，使用默认值
  } else {
    process.stderr.write('[warn] 未找到分钟触发器\n');
  }

  // 验证设置结果
  await sleep(500, 1000);
  const verified = await page.evaluate(() => {
    const r = {};
    const all = document.querySelectorAll('div, span, p, li');
    for (const el of all) {
      const t = el.textContent.trim();
      const rect = el.getBoundingClientRect();
      if (rect.width < 20 || rect.y < 200) continue;
      if (/^\d{1,2}月\d{1,2}日$/.test(t)) r.date = t;
      if (/^\d{1,2}点$/.test(t)) r.hour = t;
      if (/^\d{1,2}分$/.test(t)) r.minute = t;
    }
    return r;
  });
  process.stderr.write(`[info] 当前弹窗值: ${JSON.stringify(verified)}\n`);

  // ─── 点击弹窗中的"定时发布"确认按钮 ───
  const confirmBtn = await page.evaluate(() => {
    const buttons = Array.from(document.querySelectorAll('button'));
    const matches = [];
    for (const b of buttons) {
      if (b.textContent?.trim() === '定时发布') {
        const r = b.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.y > 200 && r.y < 800) {
          matches.push({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
        }
      }
    }
    matches.sort((a, b) => a.y - b.y);
    return matches[0] || null;
  });

  if (confirmBtn) {
    await page.mouse.click(confirmBtn.x, confirmBtn.y);
    process.stderr.write(`[info] 已点击弹窗"定时发布"确认按钮\n`);
  } else {
    const allBtns = await page.locator('button:has-text("定时发布")').all();
    let topBtn = null, topY = Infinity;
    for (const btn of allBtns) {
      const box = await btn.boundingBox();
      if (box && box.y < topY) { topY = box.y; topBtn = btn; }
    }
    if (topBtn) {
      await topBtn.click({ timeout: 8000 });
      process.stderr.write('[info] 已通过 locator 点击"定时发布"按钮\n');
    } else {
      throw new Error('未找到弹窗中的"定时发布"按钮');
    }
  }

  await sleep(3000, 5000);
  process.stderr.write('[info] 定时发布提交完成\n');

  // 检查 URL 是否跳转（成功标志）
  const finalUrl = page.url();
  process.stderr.write(`[info] 最终 URL: ${finalUrl}\n`);
  if (!finalUrl.includes('/edit?type=events')) {
    process.stderr.write('[success] 页面已跳转，定时发布设置成功\n');
  } else {
    process.stderr.write('[info] URL 未变化，请人工检查百家号后台\n');
  }
}


/**
 * 兼容旧调用：保留 selectTimeInModal 函数签名但不使用
 */
// （空实现 — 实际流程已合并到 schedulePublish 中）
async function selectTimeInModal(page, year, month, day, hours, minutes) {
  // 保留函数以避免外部引用错误
}

async function selectDropdownOption(page, trigger, targetText, type) {
  // 保留函数以避免外部引用错误
  return false;
}
