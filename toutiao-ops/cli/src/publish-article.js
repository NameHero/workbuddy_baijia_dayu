import { readFileSync } from 'fs';
import { marked } from 'marked';
import { launchBrowser, closeBrowser, sleep, waitForStable, dismissOverlays } from './browser.js';
import { ensureLoggedIn } from './auth-guard.js';

const PUBLISH_URL = 'https://mp.toutiao.com/profile_v4/graphic/publish';
const TITLE_MAX_LEN = 30;
const TITLE_MIN_LEN = 2;

/**
 * 发布图文文章。
 * 参数:
 *   --title          文章标题（必填）
 *   --content        正文文本
 *   --content-file   从文件读取正文
 *   --cover          封面图片路径（必填，单图模式）
 *   --cover-mode     封面模式: single / triple / none（默认 single）
 *   --first-publish  勾选"头条首发"
 *   --collection     添加至合集名称
 *   --no-weitoutiao  取消"同时发布微头条"
 *   --declaration    作品声明，逗号分隔
 *   --draft          存草稿
 *   --schedule       定时发布时间（ISO格式，如 2026-05-18T23:59:00）
 */
export async function publishArticle(opts) {
  const { context, page } = await launchBrowser(opts);
  try {
    await ensureLoggedIn(page);
    await page.goto(PUBLISH_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await waitForStable(page);
    await sleep(1500, 2500);
    await dismissOverlays(page);

    // ── 标题（2~30 字） ──
    let title = opts.title;
    if (title.length < TITLE_MIN_LEN) {
      throw new Error(`标题过短：至少 ${TITLE_MIN_LEN} 个字，当前 ${title.length} 个字`);
    }
    if (title.length > TITLE_MAX_LEN) {
      title = title.slice(0, TITLE_MAX_LEN);
      process.stderr.write(`[warn] 标题超过 ${TITLE_MAX_LEN} 字限制，已自动截断为：${title}\n`);
    }
    const titleSelector = 'textarea[placeholder*="标题"], input[placeholder*="标题"], [class*="title"] textarea, [class*="title"] input';
    await page.waitForSelector(titleSelector, { timeout: 15000 });
    await sleep(300, 600);
    await page.click(titleSelector, { force: true });
    await page.keyboard.type(title, { delay: 50 + Math.random() * 80 });
    await sleep(500, 1000);

    // ── 正文 ──
    let content = opts.content || '';
    if (opts.contentFile) {
      content = readFileSync(opts.contentFile, 'utf-8');
    }
    content = content.replace(/\\n/g, '\n');
    if (content) {
      const editorSelector = '[contenteditable="true"]';
      await page.waitForSelector(editorSelector, { timeout: 15000 });
      await sleep(300, 600);
      await page.click(editorSelector, { force: true });
      await sleep(200, 400);

      if (opts.format === 'markdown' || opts.contentFile?.match(/\.md$/i)) {
        await pasteMarkdownAsRichText(page, content, editorSelector);
      } else {
        await typePlainText(page, content);
      }
    }
    await sleep(500, 1000);

    // ── 展示封面 ──
    await setCoverMode(page, opts.coverMode || 'single', opts.cover);
    await sleep(500, 1000);

    // ── 声明首发 ──
    if (opts.firstPublish) {
      await clickLabel(page, '头条首发');
    }
    await sleep(300, 500);

    // ── 合集 ──
    if (opts.collection) {
      await addToCollection(page, opts.collection);
    }
    await sleep(300, 500);

    // ── 同时发布微头条（默认已勾选，--no-weitoutiao 取消） ──
    if (opts.weitoutiao === false) {
      await uncheckWeitoutiao(page);
    }
    await sleep(300, 500);

    // ── 作品声明 ──
    if (opts.declaration) {
      await setDeclarations(page, opts.declaration);
    }
    await sleep(500, 1000);

    // ── 发布 / 草稿 / 定时发布 ──
    await dismissOverlays(page);
    if (opts.draft) {
      // 页面底部没有独立草稿按钮，草稿已自动保存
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
        return {
          success: true,
          action: 'scheduled',
          title,
          scheduleTime: opts.schedule,
          url: page.url(),
        };
      } catch (scheduleErr) {
        process.stderr.write(`[error] 定时发布失败: ${scheduleErr.message}\n`);
        process.stderr.write('[info] 降级为保存草稿（头条号自动保存）...\n');
        return {
          success: true,
          action: 'draft_saved',
          title,
          message: `定时发布失败(${scheduleErr.message})，草稿已自动保存`,
          url: page.url(),
        };
      }
    }

    // 点击"预览并发布"按钮（立即发布）
    await dismissOverlays(page);
    const publishBtn = page.locator('button:has-text("预览并发布")').first();
    await publishBtn.scrollIntoViewIfNeeded().catch(() => {});
    await sleep(300, 500);
    await publishBtn.click({ force: true, timeout: 10000 });
    await sleep(3000, 5000);
    await waitForStable(page);

    // 预览页面需要再次点击"确认发布"
    const confirmPublish = page.locator('button:has-text("确认发布"), button:has-text("发布")').first();
    await confirmPublish.click({ timeout: 10000 }).catch(() => {});
    await sleep(2000, 4000);

    // 可能还有二次确认弹窗
    const confirmBtn = page.locator('button:has-text("确定"), button:has-text("确认")').first();
    await confirmBtn.click({ timeout: 5000 }).catch(() => {});

    await sleep(2000, 4000);
    await waitForStable(page);

    return {
      success: true,
      action: 'published',
      title,
      url: page.url(),
    };
  } finally {
    await closeBrowser(context);
  }
}

async function setCoverMode(page, mode, coverPath) {
  try {
    const modeLabels = {
      single: '单图',
      triple: '三图',
      none: '无封面',
    };
    const label = modeLabels[mode] || modeLabels.single;

    const radio = page.locator(`text=${label}`).first();
    await radio.click({ timeout: 5000 });
    await sleep(500, 800);

    if (mode !== 'none' && coverPath) {
      const paths = coverPath.split(',').map(p => p.trim()).filter(Boolean);

      // 点击封面区域的 + 号，打开图片上传侧边栏
      const coverArea = page.locator('[class*="cover"] [class*="add"], [class*="cover"] [class*="upload"], [class*="cover"] [class*="plus"]').first();
      await coverArea.click({ timeout: 5000 }).catch(async () => {
        // 备选：点击"预览"旁的 + 号
        await page.locator('[class*="cover-upload"]').first().click({ timeout: 3000 });
      });
      await sleep(1000, 2000);

      // 侧边栏打开后，点击"本地上传"按钮触发文件选择
      const [fileChooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 10000 }),
        page.locator('text=本地上传').first().click({ timeout: 5000 }),
      ]);

      if (fileChooser) {
        await fileChooser.setFiles(paths);
        await sleep(3000, 5000);
      }

      // 等待图片上传完成，点击"确定"关闭侧边栏
      const confirmBtn = page.locator('.byte-drawer-wrapper button:has-text("确定"), .upload-image-panel button:has-text("确定")').first();
      await confirmBtn.waitFor({ timeout: 10000 });
      await sleep(500, 800);
      await confirmBtn.click();
      await sleep(1000, 2000);
    }
  } catch {
    // 封面上传失败，尝试关闭可能残留的侧边栏
    await page.locator('.byte-drawer-wrapper button:has-text("取消")').first()
      .click({ timeout: 3000 }).catch(() => {});
    await page.keyboard.press('Escape').catch(() => {});
    await sleep(500, 800);
  }
}

async function addToCollection(page, collectionName) {
  try {
    const addBtn = page.locator('text=添加至合集').first();
    await addBtn.click({ timeout: 5000 });
    await sleep(500, 1000);

    // 在弹出的合集选择面板中搜索或选择
    const searchInput = page.locator('[class*="collection"] input, [class*="search"] input').first();
    await searchInput.fill(collectionName, { timeout: 5000 }).catch(async () => {
      // 没有搜索框，直接找匹配的合集名
    });
    await sleep(500, 1000);

    const item = page.locator(`text=${collectionName}`).first();
    await item.click({ timeout: 5000 });
    await sleep(300, 600);

    // 点确认
    const confirmBtn = page.locator('button:has-text("确定"), button:has-text("确认")').first();
    await confirmBtn.click({ timeout: 3000 }).catch(() => {});
  } catch {
    // 合集添加失败不阻塞
  }
}

async function uncheckWeitoutiao(page) {
  try {
    // "同时发布微头条" 默认已勾选，点击取消
    const checkbox = page.locator('text=发布得更多收益').first();
    await checkbox.click({ timeout: 5000 });
    await sleep(200, 400);
  } catch {
    // 取消失败不阻塞
  }
}

async function clickLabel(page, labelText) {
  try {
    const el = page.locator(`text=${labelText}`).first();
    await el.scrollIntoViewIfNeeded().catch(() => {});
    await el.click({ timeout: 5000 });
    await sleep(200, 400);
  } catch {}
}

async function setDeclarations(page, declarationStr) {
  const declarations = declarationStr.split(',').map(d => d.trim()).filter(Boolean);
  const labelMap = {
    '取材网络': '取材网络',
    '引用站内': '引用站内',
    '个人观点': '个人观点，仅供参考',
    '引用AI': '引用AI',
    '虚构演绎': '虚构演绎，故事经历',
    '投资观点': '投资观点，仅供参考',
    '健康医疗': '健康医疗分享，仅供参考',
  };

  for (const decl of declarations) {
    const fullLabel = labelMap[decl] || decl;
    try {
      const checkbox = page.locator(`text=${fullLabel}`).first();
      await checkbox.scrollIntoViewIfNeeded().catch(() => {});
      await checkbox.click({ timeout: 3000 });
      await sleep(200, 400);
    } catch {}
  }
}

async function pasteMarkdownAsRichText(page, markdownContent, editorSelector) {
  const html = marked.parse(markdownContent, { breaks: true, gfm: true });
  await page.evaluate(
    ({ html, selector }) => {
      const editor = document.querySelector(selector);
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

async function schedulePublish(page, scheduleTime) {
  process.stderr.write(`[info] 开始设置头条号定时发布，目标时间: ${scheduleTime}\n`);

  // 解析目标时间
  const timeMatch = scheduleTime.match(/(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):?(\d{2})?/);
  if (!timeMatch) {
    throw new Error(`无效的定时时间格式: ${scheduleTime}，请使用 ISO 格式如 2026-05-18T23:59:00`);
  }
  const month = parseInt(timeMatch[2], 10);
  const day = parseInt(timeMatch[3], 10);
  const hours = parseInt(timeMatch[4], 10);
  const minutes = parseInt(timeMatch[5], 10);
  const targetDateText = `${String(month).padStart(2, '0')}月${String(day).padStart(2, '0')}日`;
  const targetDateTextShort = `${month}月${day}日`;  // 不带前导零: "6月23日"
  process.stderr.write(`[debug] 目标: ${targetDateText} (简写: ${targetDateTextShort}) ${hours}时 ${minutes}分\n`);

  // ── 第一步：滚动到底部，点击"定时发布" ──
  await dismissOverlays(page);
  await sleep(500, 1000);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await sleep(1000, 1500);

  const scheduleBtn = page.locator('button:has-text("定时发布")').first();
  await scheduleBtn.scrollIntoViewIfNeeded().catch(() => {});
  await sleep(300, 500);
  await scheduleBtn.click({ force: true, timeout: 10000 });
  process.stderr.write('[info] 已点击"定时发布"按钮\n');
  await sleep(3000, 4000);

  // ── 第二步：确认弹窗出现 ──
  const modal = page.locator('.byte-modal.common-timing-picker').first();
  try {
    await modal.waitFor({ state: 'visible', timeout: 8000 });
    process.stderr.write('[info] 弹窗已出现\n');
  } catch {
    throw new Error('定时发布弹窗未出现。请确认封面已上传（--cover 参数必填）。');
  }

  // ── 第三步：用 Playwright 原生点击操作三个 byte-select ──
  // 关键：不用 evaluate 点击，因为字节组件库依赖 React 合成事件
  // 方案来源：2026-05-27 验证记录（references/publish-article.md）
  //   - 彻底抛弃键盘导航
  //   - 直接点击匹配的选项文本
  //   - 多文本数组匹配应对不同显示格式

  // 打开指定索引的 byte-select 下拉（带幂等处理：已打开则直接返回）
  async function openSelect(selectIndex) {
    const selectRoot = modal.locator('.byte-select').nth(selectIndex);
    const isOpenNow = await selectRoot.evaluate(el => el.classList.contains('byte-select-open')).catch(() => false);
    if (isOpenNow) return true;

    await selectRoot.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    const clickTargets = ['.byte-select-view', '.byte-select-view-value', '.byte-select-view-inner', '.byte-select-arrow'];
    for (const target of clickTargets) {
      const targetEl = modal.locator('.byte-select').nth(selectIndex).locator(target).first();
      if (!(await targetEl.isVisible({ timeout: 500 }).catch(() => false))) continue;
      try {
        await targetEl.click({ timeout: 3000 });
      } catch { continue; }
      await sleep(1200, 1800);
      const isOpen = await selectRoot.evaluate(el => el.classList.contains('byte-select-open')).catch(() => false);
      if (isOpen) return true;
    }
    // 兜底：点击 .byte-select 本身
    try {
      await selectRoot.click({ timeout: 5000 });
    } catch {
      await selectRoot.click({ force: true, timeout: 5000 });
    }
    await sleep(1800, 2200);
    return await selectRoot.evaluate(el => el.classList.contains('byte-select-open')).catch(() => false);
  }

  // 在 document 中找到匹配 targetTexts 的下拉选项（class 含 "option"、可见的叶子元素），
  // 用 Playwright 元素句柄点击（自动滚动到该项并做可点击性校验），避免坐标点击命中虚拟滚动邻项。
  async function clickOption(targetTexts) {
    const handle = await page.evaluateHandle((texts) => {
      const targetNums = texts.map(t => parseInt(t.replace(/[^0-9]/g, ''), 10)).filter(n => !isNaN(n));
      const all = document.querySelectorAll('[class*="option"]');
      for (const el of all) {
        if (el.children.length > 0) continue;            // 只要叶子元素
        if (el.offsetParent === null) continue;          // 仅可见项
        const r = el.getBoundingClientRect();
        if (r.width < 8 || r.height < 8) continue;
        const t = (el.textContent || '').trim();
        if (!t || t.length > 15) continue;
        if (texts.includes(t)) return el;                // 精确文本匹配优先
        const num = parseInt(t.replace(/[^0-9]/g, ''), 10);
        const stripped = t.replace(/[时分月日\s]/g, '');
        if (targetNums.includes(num) && stripped.length <= 2 && /^\d+$/.test(stripped)) return el; // 纯数字匹配
      }
      return null;
    }, targetTexts);
    const el = handle.asElement();
    if (!el) return false;
    const txt = (await el.textContent().catch(() => '')) || '';
    await el.scrollIntoViewIfNeeded();
    await el.click({ timeout: 4000 });
    process.stderr.write(`[schedule] 已点击选项: "${txt.trim()}"\n`);
    return true;
  }

  // 读取某个 byte-select 当前显示值（用于选中后校验）
  async function getSelectDisplay(selectIndex) {
    const sel = modal.locator('.byte-select').nth(selectIndex);
    const v = await sel.locator('.byte-select-view-value, .byte-select-view-inner, input').first().textContent().catch(() => '');
    return (v || '').trim();
  }

  // 打开下拉 → 点击目标选项 → 回读校验 → 失败重试（最多 3 次）
  async function pickSelectValue(selectIndex, targetTexts, typeLabel) {
    process.stderr.write(`[schedule] 设置 ${typeLabel}: 候选文本=${JSON.stringify(targetTexts)}\n`);
    const verify = async () => {
      const disp = await getSelectDisplay(selectIndex);
      return targetTexts.some(t => disp.replace(/\s/g, '').includes(t.replace(/\s/g, '')));
    };
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      const opened = await openSelect(selectIndex);
      if (!opened) { lastErr = new Error('select 未能打开'); await sleep(300, 500); continue; }
      const clicked = await clickOption(targetTexts);
      await sleep(500, 800);
      if (!clicked) { lastErr = new Error('未找到匹配选项'); await page.keyboard.press('Escape').catch(() => {}); await sleep(300, 500); continue; }
      const ok = await verify();
      if (ok) {
        process.stderr.write(`[schedule] ✅ ${typeLabel} 已验证选择正确 (显示: ${await getSelectDisplay(selectIndex)})\n`);
        return;
      }
      const shown = await getSelectDisplay(selectIndex);
      lastErr = new Error(`校验失败，显示值="${shown}" 期望之一=${JSON.stringify(targetTexts)}`);
      process.stderr.write(`[schedule] ⚠️ ${typeLabel} 校验失败，重试 (${attempt + 1}/3)\n`);
      await page.keyboard.press('Escape').catch(() => {});
      await sleep(400, 600);
    }
    throw lastErr || new Error(`${typeLabel} 选择失败`);
  }

  // 多文本数组匹配，应对不同显示格式
  // 文档记录：日期显示 "05月19日"，小时显示纯数字 "23"，分钟显示纯数字 "0"
  const dateTexts = [targetDateText, targetDateTextShort]; // ["06月23日", "6月23日"]
  const hourTexts = [`${hours} 时`, `${hours}时`, `${hours}`, String(hours).padStart(2, '0')]; // ["7 时", "7时", "7", "07"]
  const minuteTexts = [`${minutes} 分`, `${minutes}分`, `${minutes}`, String(minutes).padStart(2, '0')]; // ["0 分", "0分", "0", "00"]

  // 日期和小时必须精准（用户要求），分钟失败可降级为默认值
  try {
    await pickSelectValue(0, dateTexts, '日期');
  } catch (e) {
    throw new Error(`日期选择失败（必须精准）: ${e.message}`);
  }

  try {
    await pickSelectValue(1, hourTexts, '小时');
  } catch (e) {
    throw new Error(`小时选择失败（必须精准）: ${e.message}`);
  }

  try {
    await pickSelectValue(2, minuteTexts, '分钟');
  } catch (e) {
    process.stderr.write(`[warn] 分钟选择失败，使用默认值: ${e.message}\n`);
  }

  // ── 第四步：点击"预览并定时发布" ──
  process.stderr.write('[schedule] 点击"预览并定时发布"...\n');
  const confirmBtn = modal.locator('button.byte-btn-primary, button:has-text("预览并定时发布")').first();
  await confirmBtn.click({ timeout: 8000 });
  process.stderr.write('[schedule] 已点击"预览并定时发布"\n');

  await sleep(3000, 5000);
  await waitForStable(page);

  // ── 第四步b：处理预览 iframe / 确认弹窗 ──
  // 文档记录：点击"预览并定时发布"后，平台进入预览状态
  // 页面底部出现"返回编辑"和"定时发布"两个按钮，需点击"定时发布"最终提交
  process.stderr.write('[schedule] 检测预览状态 / 确认按钮...\n');

  // 用 evaluate 查找文本精确等于"定时发布"的 byte-btn-primary 按钮
  // （排除"预览并定时发布"，因为弹窗已关闭）
  const finalConfirmBtn = await page.evaluate(() => {
    const buttons = document.querySelectorAll('button.byte-btn-primary, button');
    for (const btn of buttons) {
      const text = btn.textContent?.trim();
      if (text === '定时发布' && btn.offsetParent !== null) {
        const r = btn.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) {
          return { x: r.x + r.width / 2, y: r.y + r.height / 2, text, class: btn.className?.slice(0, 60) };
        }
      }
    }
    return null;
  });

  let confirmed = false;
  if (finalConfirmBtn) {
    process.stderr.write(`[schedule] 找到预览状态确认按钮: "${finalConfirmBtn.text}" at (${Math.round(finalConfirmBtn.x)},${Math.round(finalConfirmBtn.y)})\n`);
    await page.mouse.click(finalConfirmBtn.x, finalConfirmBtn.y);
    confirmed = true;
    process.stderr.write('[schedule] ✅ 已点击预览状态确认按钮\n');
    await sleep(3000, 5000);
    await waitForStable(page);
  }

  if (!confirmed) {
    // 备选：查找其他确认按钮
    const confirmButtons = [
      'button:has-text("确认定时发布")',
      'button:has-text("确认发布")',
      'button:has-text("确认")',
      'button:has-text("确定")',
    ];
    for (const sel of confirmButtons) {
      const btn = page.locator(sel).first();
      if (await btn.isVisible({ timeout: 2000 }).catch(() => false)) {
        process.stderr.write(`[schedule] 找到确认按钮: ${sel}，点击...\n`);
        try {
          await btn.click({ timeout: 3000 });
          confirmed = true;
          process.stderr.write('[schedule] ✅ 已点击确认按钮\n');
          await sleep(3000, 5000);
          await waitForStable(page);
          break;
        } catch (e) {
          process.stderr.write(`[schedule] 点击失败: ${e.message.slice(0, 60)}\n`);
        }
      }
    }
  }

  if (!confirmed) {
    // 检查 iframe
    const frames = page.frames();
    process.stderr.write(`[schedule] 当前页面有 ${frames.length} 个 frame\n`);
    for (const frame of frames) {
      if (frame === page.mainFrame()) continue;
      try {
        const frameBtn = frame.locator('button:has-text("确认"), button:has-text("确定"), button:has-text("发布")').first();
        if (await frameBtn.isVisible({ timeout: 1000 }).catch(() => false)) {
          await frameBtn.click({ timeout: 3000 });
          confirmed = true;
          process.stderr.write('[schedule] ✅ 在 iframe 中点击确认按钮\n');
          await sleep(3000, 5000);
          break;
        }
      } catch {}
    }
  }

  if (!confirmed) {
    process.stderr.write('[schedule] 未找到确认按钮\n');
  }

  // ── 第五步：等待跳转到文章列表（成功标志）──
  try {
    await page.waitForURL('**/articles**', { timeout: 15000 });
    process.stderr.write('[schedule] ✅ 页面已跳转到文章列表，定时发布成功！\n');
  } catch (e) {
    const currentUrl = page.url();
    throw new Error(`定时发布可能失败，页面未跳转到文章列表。当前 URL: ${currentUrl}`);
  }

  await waitForStable(page);
  process.stderr.write('[info] 头条号定时发布完成\n');
}
