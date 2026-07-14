import { readFileSync } from 'fs';

import { marked } from 'marked';

import { launchBrowser, closeBrowser, sleep, waitForStable, dismissOverlays } from './browser.js';

import { ensureLoggedIn } from './auth-guard.js';



const DASHBOARD_URL = 'https://mp.dayu.com/dashboard/index';

const TITLE_MIN_LEN = 5;

const TITLE_MAX_LEN = 50;



/**

 * 发布文章到大鱼号。

 * 参数:

 *   --title          文章标题（必填，5~50字）

 *   --content        正文文本

 *   --content-file   从文件读取正文（.md 自动识别 Markdown）

 *   --cover          封面图片路径

 *   --draft          存为草稿而非直接发布

 *   --schedule       定时发布时间（ISO格式，如 2026-05-18T23:59:00）

 *   --strip-title    从正文中去除与标题匹配的行

 */

export async function publishArticle(opts) {

  const { browser, context, page } = await launchBrowser(opts);

  try {

    await ensureLoggedIn(page);



    // 导航到 dashboard，然后点击"发布内容"进入编辑器

    await page.goto(DASHBOARD_URL, { waitUntil: 'domcontentloaded', timeout: 30000 });

    await sleep(3000, 5000);

    await dismissOverlays(page);

    await sleep(1000, 2000);



    // 点击"发布内容"按钮（左上角，会展开下拉菜单）

    // 用 evaluate 点击以确保展开菜单，然后选"图文"

    try {

      const clicked = await page.evaluate(() => {

        const btn = document.querySelector('.publish_btn');

        if (btn) { btn.click(); return 'publish_btn'; }

        const a = document.querySelector('a[href*="write"]');

        if (a) { a.click(); return 'write_link'; }

        return null;

      });

      if (clicked === 'publish_btn') {

        process.stderr.write('[info] 已点击"发布内容"按钮（展开菜单）\n');

        await sleep(1000, 2000);

        // 选择"图文"菜单项

        const menuClicked = await page.evaluate(() => {

          const links = document.querySelectorAll('.publish_menus a');

          for (const a of links) {

            if (a.textContent?.trim() === '图文') {

              a.click();

              return true;

            }

          }

          return false;

        });

        if (menuClicked) {

          process.stderr.write('[info] 已选择"图文"菜单项\n');

        } else {

          process.stderr.write('[warn] 未找到"图文"菜单项\n');

        }

      } else if (clicked === 'write_link') {

        process.stderr.write('[info] 已通过写文章链接进入编辑器\n');

      } else {

        // 兜底：用 locator 尝试

        const publishContentBtn = page.locator('text=发布内容').first();

        const btnCount = await publishContentBtn.count();

        if (btnCount > 0) {

          await publishContentBtn.click({ timeout: 10000 });

          process.stderr.write('[info] 已点击"发布内容"按钮（locator兜底）\n');

        }

      }

    } catch (err) {

      process.stderr.write(`[warn] 点击发布内容失败: ${err.message}\n`);

    }



    // 等待编辑器 JS 渲染完成

    await sleep(5000, 8000);

    await dismissOverlays(page);

    await sleep(2000, 3000);



    // 强力关闭所有弹窗（包括 widgets-pop 等遮挡层）

    await page.evaluate(() => {

      document.querySelectorAll('.widgets-pop, .ant-modal-wrap, .ant-modal-mask, [class*="modal-mask"], [class*="popup"]').forEach(el => {

        el.style.display = 'none';

      });

    });

    await sleep(500, 1000);



    // ── 标题 ──

    let title = opts.title;

    if (title.length < TITLE_MIN_LEN) {

      title = (title + ' 美好时光').slice(0, TITLE_MAX_LEN);

      process.stderr.write(`[warn] 标题少于 ${TITLE_MIN_LEN} 字，已自动补足为：${title}\n`);

    }

    if (title.length > TITLE_MAX_LEN) {

      title = title.slice(0, TITLE_MAX_LEN);

      process.stderr.write(`[warn] 标题超过 ${TITLE_MAX_LEN} 字限制，已自动截断为：${title}\n`);

    }



    // 大鱼号标题输入框：input.article-write_box-title-input 或 input#title

    let titleFilled = false;

    try {

      await page.waitForSelector('input.article-write_box-title-input, input#title', { timeout: 15000 });

      const titleInput = page.locator('input.article-write_box-title-input, input#title').first();

      await titleInput.click();

      await page.keyboard.press('Control+a');

      await page.keyboard.press('Delete');

      await page.keyboard.type(title, { delay: 50 + Math.random() * 50 });

      titleFilled = true;

      process.stderr.write('[info] 标题已填入\n');

    } catch (err) {

      process.stderr.write(`[warn] 标题输入失败: ${err.message}\n`);

    }



    if (!titleFilled) {

      throw new Error('未找到标题输入框');

    }



    await sleep(500, 1000);



    // ── 正文 ──

    let content = opts.content || '';

    if (opts.contentFile) {

      content = readFileSync(opts.contentFile, 'utf-8');

    }

    content = content.replace(/\\n/g, '\n');



    // 去除标题行

    if (opts.stripTitle && title && content) {

      const titlePatterns = [

        new RegExp(`^#?\\s*${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[\\s\\n]*`, 'm'),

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

      let contentSet = false;



      // 方式1：通过 UEditor API 设置 HTML

      try {

        // 先等编辑器容器出现

        await page.waitForSelector('iframe[class*="edui-editor-iframe"]', { timeout: 15000 }).catch(() => {});

        await sleep(2000, 3000);



        // 再等 UEditor JS API 就绪

        let ueReady = false;

        for (let attempt = 0; attempt < 8; attempt++) {

          ueReady = await page.evaluate(() => {

            try {

              const ue = window.UE?.instants?.['ueditorInstant0'];

              return ue && typeof ue.setContent === 'function';

            } catch { return false; }

          });

          if (ueReady) break;

          process.stderr.write(`[debug] 等待 UEditor 就绪... (${attempt + 1}/5)\n`);

          await sleep(2000, 3000);

        }



        if (!ueReady) throw new Error('UEditor 未在超时内就绪');



        // 额外等待确保 UEditor 完全稳定

        await sleep(2000, 3000);

        const html = marked.parse(content, { breaks: true, gfm: true });

        process.stderr.write(`[debug] HTML 长度: ${html.length}, 包含 img: ${html.includes('<img')}\n`);

        await page.evaluate((htmlContent) => {

          const ue = window.UE.instants['ueditorInstant0'];

          ue.setContent(htmlContent);

        }, html);

        contentSet = true;

        process.stderr.write('[info] 正文已通过 UEditor API 设置\n');

      } catch (err) {

        process.stderr.write(`[warn] UEditor API 方式失败: ${err.message}\n`);

      }



      // 方式2：通过 iframe 的 body 直接设置

      if (!contentSet) {

        try {

          const iframe = await page.$('iframe[class*="edui-editor-iframe"]');

          if (iframe) {

            const frame = await iframe.contentFrame();

            if (frame) {

              const html = marked.parse(content, { breaks: true, gfm: true });

              await frame.evaluate((htmlContent) => {

                document.body.innerHTML = htmlContent;

              }, html);

              contentSet = true;

              process.stderr.write('[info] 正文已通过 iframe body 设置\n');

            }

          }

        } catch {}

      }



      if (!contentSet) {

        throw new Error('未找到正文编辑器');

      }

    }



    await sleep(1000, 2000);



    // ── 封面图 ──

    if (opts.cover) {

      await setCover(page, opts.cover);

      await sleep(500, 1000);

    }



    // ── 发布 / 草稿 / 定时发布 ──

    await dismissOverlays(page);



    if (opts.draft) {

      await saveDraft(page);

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
        process.stderr.write('[info] 不再静默降级为成功，如实返回失败结果\n');
        // 为防内容丢失，兜底存草稿（但结果明确标记为失败，由调用方决定是否重试）
        try {
          await saveDraft(page);
          process.stderr.write('[info] 已自动存为草稿，可人工重试定时发布\n');
        } catch (draftErr) {
          process.stderr.write(`[warn] 草稿保存也失败: ${draftErr.message}\n`);
        }
        return {
          success: false,
          action: 'schedule_failed_draft_saved',
          title,
          message: `定时发布失败(${scheduleErr.message})，已自动存为草稿待人工重试`,
          url: page.url(),
        };
      }
    }



    // 立即发布：滚动到底部，设置信息来源 + 单封面

    await dismissOverlays(page);

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    await sleep(1000, 1500);



    // 切换为「单封面」模式

    const coverCoords = await page.evaluate(() => {

      const allEls = document.querySelectorAll('*');

      for (const el of allEls) {

        const t = el.textContent?.trim() || '';

        if (t === '单封面' && el.children.length === 0 && el.offsetParent !== null) {

          const parent = el.parentElement;

          if (parent) {

            const wRadio = parent.querySelector('.w-radio') || parent.previousElementSibling?.querySelector('.w-radio') || parent.closest('[class*="option"]')?.querySelector('.w-radio');

            if (wRadio) {

              const r = wRadio.getBoundingClientRect();

              if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };

            }

            const r = el.getBoundingClientRect();

            if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };

          }

        }

      }

      return null;

    });

    if (coverCoords) {

      await page.mouse.click(coverCoords.x, coverCoords.y);

      process.stderr.write('[info] 已切换单封面模式\n');

      await sleep(500, 1000);

    } else {

      process.stderr.write('[warn] 未找到单封面选项\n');

    }



    // 选择信息来源为「AI生成」（必填）

    const sourceSelected = await page.evaluate(() => {

      const aiRadio = document.querySelector('input[type="radio"][value="AI生成"]');

      if (aiRadio) { aiRadio.click(); return 'AI生成'; }

      return null;

    });

    if (sourceSelected) {

      process.stderr.write(`[info] 信息来源: ${sourceSelected}\n`);

    } else {

      process.stderr.write('[warn] 未找到信息来源 AI生成 选项\n');

    }

    await sleep(500, 1000);



    // 点击「发表」按钮（用坐标方式确保触发）

    const btnCoords = await page.evaluate(() => {

      const buttons = Array.from(document.querySelectorAll('button'));

      for (const btn of buttons) {

        if (btn.textContent?.trim() === '发表') {

          const r = btn.getBoundingClientRect();

          if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };

        }

      }

      return null;

    });

    if (btnCoords) {

      process.stderr.write(`[info] "发表"按钮坐标: (${Math.round(btnCoords.x)}, ${Math.round(btnCoords.y)})\n`);

      await page.mouse.click(btnCoords.x, btnCoords.y);

    } else {

      process.stderr.write('[warn] 未找到"发表"按钮坐标，用locator方式\n');

      const publishBtn = page.locator('button:has-text("发表")').first();

      await publishBtn.scrollIntoViewIfNeeded().catch(() => {});

      await publishBtn.click({ force: true, timeout: 10000 });

    }



    await sleep(2000, 3000);



    // 等待并点击「确认发表」弹窗（文章预览确认）

    let confirmed = false;

    try {

      const confirmPublishBtn = page.locator('button:has-text("确认发表")');

      await confirmPublishBtn.waitFor({ state: 'visible', timeout: 15000 });

      await sleep(500, 1000);

      await confirmPublishBtn.click({ timeout: 8000 });

      confirmed = true;

      process.stderr.write('[info] 已点击"确认发表"\n');

    } catch (err) {

      process.stderr.write(`[warn] 未等到"确认发表"弹窗: ${err.message}\n`);

    }



    if (!confirmed) {

      // 兜底：找「确定」「确认」

      for (const text of ['确定', '确认']) {

        try {

          const btn = page.locator(`button:has-text("${text}")`).first();

          if (await btn.count() > 0 && await btn.isVisible().catch(() => false)) {

            await btn.click({ timeout: 5000 });

            confirmed = true;

            process.stderr.write(`[info] 已点击"${text}"（兜底）\n`);

            break;

          }

        } catch {}

      }

    }



    await sleep(3000, 5000);

    await waitForStable(page);



    // 结果校验：检查 URL 跳转 + 错误提示

    const finalUrl = page.url();

    process.stderr.write(`[debug] 发布后URL: ${finalUrl}\n`);



    const allMessages = await page.evaluate(() => {

      const msgs = [];

      document.querySelectorAll('[class*="toast"], [class*="message"], [class*="notice"], [class*="notification"], [class*="alert"]').forEach(el => {

        const t = el.textContent?.trim();

        if (t && t.length < 200 && el.offsetParent !== null) msgs.push(t);

      });

      return msgs;

    });



    const errorKeywords = ['请选择', '失败', '错误', '不能为空', '必填', '请填写', '发布失败', '审核不通过'];

    const errorMsg = allMessages.find(msg => errorKeywords.some(kw => msg.includes(kw)));

    if (errorMsg) {

      throw new Error(`发布被拒绝: ${errorMsg}`);

    }



    if (!finalUrl.includes('/write')) {

      process.stderr.write(`[info] URL已跳转到 ${finalUrl}，发布成功\n`);

    } else {

      process.stderr.write('[warn] URL未跳转（仍在 /write 页），请人工核查大鱼号后台\n');

    }



    return {

      success: true,

      action: 'published',

      title,

      url: finalUrl,

    };

  } finally {

    await closeBrowser(browser, context, opts);

  }

}



async function saveDraft(page) {

  try {

    // 1. 滚动到底部，让信息来源和保存按钮可见

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    await sleep(1000, 2000);



    // 2. 选择信息来源为"AI生成"

    try {

      // 找 value="AI生成" 的 radio

      const aiRadio = await page.$('input[type="radio"][value="AI生成"]');

      if (aiRadio) {

        // 点击 radio 旁边的 label 或 radio 本身

        await aiRadio.evaluate(el => el.click());

        process.stderr.write('[info] 已选择信息来源：AI生成\n');

      } else {

        // 备选：通过文本找

        const aiLabel = page.locator('text=AI生成').first();

        if (await aiLabel.count() > 0) {

          await aiLabel.click();

          process.stderr.write('[info] 已选择信息来源：AI生成（通过文本点击）\n');

        }

      }

      await sleep(500, 1000);

    } catch (err) {

      process.stderr.write(`[warn] 选择信息来源失败: ${err.message}\n`);

    }



    // 3. 设置封面（从正文提取图片）

    try {

      // 先点击"单封面"选项

      const singleCoverRadio = await page.$('.article-write-article-cover_normal-option:has-text("单封面") .w-radio, .article-write-article-cover_normal-option:nth-child(2) .w-radio');

      if (singleCoverRadio) {

        await singleCoverRadio.click();

        process.stderr.write('[info] 已选择单封面模式\n');

        await sleep(500, 1000);

      }



      // 滚动到封面区域

      const coverSection = await page.$('.article-write_box-cover, [class*="article-write_box-cover"]');

      if (coverSection) {

        await coverSection.scrollIntoViewIfNeeded().catch(() => {});

        await sleep(500, 1000);

      }



      // 找第一个"从正文中选择"按钮（用 evaluate 强制点击）

      const btnClicked = await page.evaluate(() => {

        const normalCover = document.querySelector('.article-write-article-cover_normal');

        if (normalCover) {

          const btn = normalCover.querySelector('button');

          if (btn && btn.textContent?.includes('从正文中选择')) {

            btn.click();

            return true;

          }

        }

        return false;

      });

      if (btnClicked) {

        process.stderr.write('[info] 已点击"从正文中选择"\n');

        await sleep(2000, 3000);



        // 从弹出的选择器中选择第一张正文图片

        const firstImg = await page.$('[class*="picker"] img, [class*="select"] img, [class*="cover-select"] img, .ant-modal-body img');

        if (firstImg) {

          await firstImg.click();

          await sleep(500, 1000);

          const confirm = page.locator('button:has-text("确定"), button:has-text("确认")').first();

          await confirm.click({ timeout: 5000 }).catch(() => {});

          process.stderr.write('[info] 已选择正文图片作为封面\n');

        } else {

          // 如果没有弹出选择器，直接关闭弹窗

          const closeBtn = page.locator('button:has-text("取消"), [class*="close"]').first();

          await closeBtn.click({ timeout: 3000 }).catch(() => {});

        }

      }

    } catch (err) {

      process.stderr.write(`[warn] 设置封面失败: ${err.message}\n`);

    }



    await sleep(500, 1000);



    // 4. 点击保存按钮（增强版）

    let saved = false;



    // 先关闭可能的遮挡弹窗

    await page.evaluate(() => {

      document.querySelectorAll('.widgets-pop, .ant-modal-wrap, .ant-modal-mask, [class*="modal-mask"], [class*="popup"], [class*="picker"]').forEach(el => {

        el.style.display = 'none';

      });

    });

    await sleep(500, 1000);



    // 调试：列出页面上所有按钮文本

    const allBtns = await page.evaluate(() => {

      return Array.from(document.querySelectorAll('button')).map(b => ({

        text: b.textContent?.trim(),

        visible: b.offsetParent !== null,

        class: b.className?.slice(0, 80),

      }));

    });

    const saveBtnTexts = allBtns.filter(b => b.text && (b.text.includes('保存') || b.text.includes('发布') || b.text.includes('发表')));

    process.stderr.write(`[debug] 页面按钮(含保存/发布/发表): ${JSON.stringify(saveBtnTexts)}\n`);



    // 策略1：找底部操作栏的保存按钮（最常见位置）

    const strategies = [

      () => page.locator('.article-write_box-bottom button:has-text("保存")').first(),

      () => page.locator('[class*="footer"] button:has-text("保存")').first(),

      () => page.locator('[class*="bottom"] button:has-text("保存")').first(),

      () => page.locator('[class*="action"] button:has-text("保存")').first(),

      () => page.locator('button:has-text("保存草稿"), button:has-text("存为草稿")').first(),

      () => page.locator('button:has-text("保存")').first(),  // 兜底

    ];



    for (let i = 0; i < strategies.length; i++) {

      try {

        const btn = strategies[i]();

        const cnt = await btn.count();

        if (cnt > 0) {

          const visible = await btn.isVisible().catch(() => false);

          process.stderr.write(`[debug] 策略${i + 1}: 找到保存按钮, count=${cnt}, visible=${visible}\n`);

          if (!visible) {

            // 强制滚动到视口再检查可见性

            await btn.scrollIntoViewIfNeeded().catch(() => {});

            await sleep(500, 800);

          }

          await btn.click({ force: true, timeout: 8000 }).catch(e => {

            process.stderr.write(`[warn] 策略${i + 1} click失败: ${e.message}\n`);

          });

          saved = true;

          process.stderr.write(`[info] 已通过策略${i + 1}点击保存按钮\n`);

          break;

        }

      } catch (e) {

        process.stderr.write(`[debug] 策略${i + 1} 失败: ${e.message}\n`);

      }

    }



    if (!saved) {

      process.stderr.write('[warn] 所有保存策略均未成功\n');

    }



    // 5. 等待保存结果

    await sleep(3000, 5000);



    // 检查是否有 toast 提示或页面变化

    try {

      const toastText = await page.evaluate(() => {

        const toasts = document.querySelectorAll('[class*="toast"], [class*="message"], [class*="notice"], [class*="notification"]');

        for (const t of toasts) {

          const text = t.textContent?.trim();

          if (text) return text;

        }

        return '';

      });

      if (toastText) {

        process.stderr.write(`[info] 页面提示: ${toastText}\n`);

      }

    } catch {}



    // 检查 URL 是否变化（保存成功通常会跳转）

    const currentUrl = page.url();

    process.stderr.write(`[debug] 当前URL: ${currentUrl}\n`);

    if (!currentUrl.includes('/write')) {

      process.stderr.write(`[info] URL已变更，说明保存/发布操作触发了页面跳转\n`);

    }



  } catch (err) {

    process.stderr.write(`[warn] 草稿保存失败: ${err.message}\n`);

    throw err;

  }

}



async function schedulePublish(page, scheduleTime) {

  process.stderr.write(`[info] 开始设置定时发布，目标时间: ${scheduleTime}\n`);



  // 解析目标时间

  const targetDate = new Date(scheduleTime);

  if (isNaN(targetDate.getTime())) {

    throw new Error(`无效的定时时间格式: ${scheduleTime}，请使用 ISO 格式如 2026-05-18T23:59:00`);

  }

  const year = targetDate.getFullYear();

  const month = targetDate.getMonth() + 1; // 1-based

  const day = targetDate.getDate();

  const hours = targetDate.getHours();

  const minutes = targetDate.getMinutes();

  process.stderr.write(`[debug] 解析时间: ${year}-${String(month).padStart(2,'0')}-${String(day).padStart(2,'0')} ${String(hours).padStart(2,'0')}:${String(minutes).padStart(2,'0')}\n`);



  // ── 第一步：勾选「定时发布」radio（在「其他设置」区域）──

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

  await sleep(1000, 1500);



  // 探查「其他设置」区域 DOM

  const otherSettingInfo = await page.evaluate(() => {

    // 找包含"其他设置"文字的区域

    const sections = Array.from(document.querySelectorAll('[class*="other"], [class*="setting"], [class*="opt"]'));

    const settingSection = sections.find(s => s.textContent?.includes('其他设置') && s.textContent?.includes('定时发布'));

    if (!settingSection) return { error: '未找到其他设置区域' };



    return {

      html: settingSection.outerHTML?.slice(0, 1500),

      class: settingSection.className,

      // 列出所有子元素中的可点击项

      children: Array.from(settingSection.querySelectorAll('*')).filter(el => el.children.length === 0 || el.tagName === 'LABEL' || el.tagName === 'DIV').map(el => ({

        tag: el.tagName,

        class: el.className?.slice(0, 60),

        text: el.textContent?.trim()?.slice(0, 30),

        visible: el.offsetParent !== null,

      })).slice(0, 20),

    };

  });

  process.stderr.write(`[debug] 其他设置区域:\n${JSON.stringify(otherSettingInfo, null, 2)}\n`);



  // 点击「定时发布」radio — 必须点击内部的 .w-radio 元素（圆圈）

  const radioClicked = await page.evaluate(() => {

    // DOM结构: div.article-write_radio > div.w-radio(圆圈) + "定时发布"文字

    const radios = document.querySelectorAll('.article-write_radio');

    for (const container of radios) {

      const t = container.textContent || '';

      if (!t.includes('定时发布') || t.includes('微信公众号')) continue;



      // 关键：点击 .w-radio 元素（实际的 radio 按钮）

      const wRadio = container.querySelector('.w-radio');

      if (wRadio) {

        wRadio.click();

        return { clicked: 'w-radio', text: t.trim().slice(0, 30) };

      }

      // 兜底：点容器

      container.click();

      return { clicked: 'container', text: t.trim().slice(0, 30) };

    }

    return null;

  });



  if (!radioClicked) {

    throw new Error('无法找到或点击"定时发布"radio按钮');

  }

  process.stderr.write(`[info] 已点击"定时发布"radio (${radioClicked})\n`);



  await sleep(2000, 3000); // 等待日期选择器出现



  try { await page.screenshot({ path: '/tmp/dayu-schedule-step1.png', fullPage: false }); } catch {}



  // ── 第二步：点击日期输入框，弹出日历选择器，选择日期 ──

  // 选中radio后会出现 .widgets-datepicker-m 容器（初始 display:none → 变为可见）

  await sleep(2000, 3000);



  // 检查日期选择器是否已出现

  const pickerVisible = await page.evaluate(() => {

    const picker = document.querySelector('.widgets-datepicker-m');

    if (!picker) return { found: false };

    return {

      found: true,

      visible: picker.offsetParent !== null,

      display: getComputedStyle(picker).display,

      html: picker.outerHTML?.slice(0, 500),

    };

  });

  process.stderr.write(`[debug] 日期选择器: ${JSON.stringify(pickerVisible)}\n`);



  // targetMinuteSlot 必须在 if 块外定义，后续 Step 3/4 也要用
  const targetMinuteSlot = Math.round(minutes / 5) * 5;

  if (pickerVisible.found) {

    // 关键：有两个 .widgets-datepicker-m（一个隐藏模板，一个可见）

    // 必须操作可见的那个（第二个），且需要触发真正的鼠标事件来打开日历弹窗

    await sleep(1000, 1500);



    // 获取可见日期选择器的坐标，用 page.mouse.click 模拟真实点击

    const coords = await page.evaluate(() => {

      const pickers = document.querySelectorAll('.widgets-datepicker-m');

      for (const p of pickers) {

        const r = p.getBoundingClientRect();

        if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };

      }

      // 兜底：找 input

      for (const p of pickers) {

        const input = p.querySelector('input');

        if (input) {

          const r = input.getBoundingClientRect();

          if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };

        }

      }

      return null;

    });



    if (coords) {

      process.stderr.write(`[info] 日期选择器坐标: (${Math.round(coords.x)}, ${Math.round(coords.y)})\n`);

      await page.mouse.click(coords.x, coords.y);

      process.stderr.write('[info] 已用 mouse.click 点击日期选择器\n');

    } else {

      process.stderr.write('[warn] 无法获取坐标，尝试 evaluate click\n');

      await page.evaluate(() => { document.querySelectorAll('.widgets-datepicker-m').forEach(p => p.click()); });

    }



    await sleep(2000, 3000); // 等待日历弹窗动画完成



    try { await page.screenshot({ path: '/tmp/dayu-schedule-step2-calendar.png', fullPage: false }); } catch {}



    // 探查日历弹窗内容

    const popupInfo = await page.evaluate(() => {

      // 查找所有新出现的可见弹窗/浮层

      const popups = document.querySelectorAll('[class*="picker"], [class*="calendar"], [class*="datepicker"], [class*="panel"], [class*="dropdown"][style*="display: block"], [class*="popup"]:not([style*="none"])');

      return Array.from(popups).map(p => ({

        class: p.className?.slice(0, 80),

        visible: p.offsetParent !== null,

        display: getComputedStyle(p).display,

        text: p.textContent?.trim()?.slice(0, 100),

      }));

    });

    process.stderr.write(`[debug] 日历弹窗元素: ${JSON.stringify(popupInfo)}\n`);



    // ── 选择时间（小时和分钟）──
    // 核心策略：完全依赖视觉交互，让 datetimepicker 插件自己更新内部状态
    // 关键修复：移除了旧的第一段日期选择逻辑（会点击到隐藏的模板容器）
    // 只使用可见容器版本，确保操作正确的 datetimepicker 实例
    //
    // 关键发现：大鱼号页面有两个 .datetimepicker 容器（一个隐藏模板，一个可见）
    // querySelector 会返回第一个（隐藏的），导致所有视图检测失败
    // 必须先找到 VISIBLE 的 datetimepicker 容器，再在里面查找子视图

    process.stderr.write('[info] 开始选择时间（视觉交互模式 v2）...\n');

    // ── Step 2a: 在可见容器中找到日期单元格并点击 ──
    const dayCellCoords = await page.evaluate((targetDay) => {
      const containers = document.querySelectorAll('.datetimepicker.dropdown-menu');
      for (const c of containers) {
        const style = getComputedStyle(c);
        if (style.display !== 'none' && c.offsetParent !== null) {
          // 先尝试 td.day
          const dayCells = c.querySelectorAll('td.day');
          for (const cell of dayCells) {
            if (cell.textContent?.trim() === String(targetDay)) {
              const r = cell.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }
          }
          // 备选：在 days 视图中查找所有 td
          const daysView = c.querySelector('.datetimepicker-days');
          if (daysView) {
            const allCells = daysView.querySelectorAll('td');
            for (const cell of allCells) {
              const t = cell.textContent?.trim();
              if (t === String(targetDay) && cell.children.length === 0) {
                const r = cell.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
              }
            }
          }
          // 最终备选：在整个容器中查找纯数字文本
          const allEls = c.querySelectorAll('td, span, a');
          for (const el of allEls) {
            const t = el.textContent?.trim();
            if (t === String(targetDay) && el.children.length === 0) {
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }
          }
          return { error: 'day cell not found in visible container', cellsCount: dayCells.length };
        }
      }
      return { error: 'no visible datetimepicker' };
    }, day);

    process.stderr.write(`[debug] 日期 ${day} 坐标: ${JSON.stringify(dayCellCoords)}\n`);

    if (dayCellCoords.x) {
      await page.mouse.click(dayCellCoords.x, dayCellCoords.y);
      await sleep(2000, 3000);

      // 检查点击日期后的视图状态（应该自动切换到 hours 视图）
      const afterDateState = await page.evaluate(() => {
        const containers = document.querySelectorAll('.datetimepicker.dropdown-menu');
        for (const c of containers) {
          const style = getComputedStyle(c);
          if (style.display !== 'none' && c.offsetParent !== null) {
            return {
              daysDisplay: c.querySelector('.datetimepicker-days') ? getComputedStyle(c.querySelector('.datetimepicker-days')).display : 'not found',
              hoursDisplay: c.querySelector('.datetimepicker-hours') ? getComputedStyle(c.querySelector('.datetimepicker-hours')).display : 'not found',
              minutesDisplay: c.querySelector('.datetimepicker-minutes') ? getComputedStyle(c.querySelector('.datetimepicker-minutes')).display : 'not found',
              inputVal: c.querySelector('input')?.value || ''
            };
          }
        }
        return { error: 'no visible container' };
      });
      process.stderr.write(`[debug] 点击日期后视图状态: ${JSON.stringify(afterDateState)}\n`);
    } else {
      process.stderr.write(`[warn] 未找到日期 ${day} 坐标: ${JSON.stringify(dayCellCoords)}\n`);
    }

    // ── Step 2b: 在可见容器中找到小时单元格并点击 ──
    // 小时格式可能是 "12" 或 "12:00"，都需要匹配
    const hourCellCoords = await page.evaluate((targetH) => {
      const containers = document.querySelectorAll('.datetimepicker.dropdown-menu');
      for (const c of containers) {
        const style = getComputedStyle(c);
        if (style.display !== 'none' && c.offsetParent !== null) {
          const hoursView = c.querySelector('.datetimepicker-hours');
          if (!hoursView || getComputedStyle(hoursView).display === 'none') {
            return { error: 'hours view not visible' };
          }
          const hStr = String(targetH);
          const hStrPadded = String(targetH).padStart(2, '0');
          // 查找小时单元格
          const cells = hoursView.querySelectorAll('td');
          for (const cell of cells) {
            const t = cell.textContent?.trim();
            // 匹配 "12" 或 "12:00" 或 "12:00" 格式
            if (t && (t === hStr || t === hStrPadded || t === hStr + ':00' || t === hStrPadded + ':00') && cell.children.length === 0) {
              const r = cell.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }
          }
          // 备选：查找 td 内的 span
          const spans = hoursView.querySelectorAll('td span');
          for (const span of spans) {
            const t = span.textContent?.trim();
            if (t && (t === hStr || t === hStrPadded || t === hStr + ':00' || t === hStrPadded + ':00')) {
              const r = span.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }
          }
          // 最终备选：找任何包含目标小时文本的 td（排除有子元素的）
          for (const cell of cells) {
            const t = cell.textContent?.trim();
            if (t && t.includes(hStr + ':00') && cell.children.length === 0) {
              const r = cell.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }
          }
          return { error: 'hour cell not found', targetH, cellsCount: cells.length, sampleTexts: Array.from(cells).slice(0, 5).map(c => c.textContent?.trim()) };
        }
      }
      return { error: 'no visible datetimepicker' };
    }, hours);

    process.stderr.write(`[debug] 小时 ${hours} 坐标: ${JSON.stringify(hourCellCoords)}\n`);

    if (hourCellCoords.x) {
      await page.mouse.click(hourCellCoords.x, hourCellCoords.y);
      await sleep(2000, 3000);

      // 检查点击小时后的视图状态（应该自动切换到 minutes 视图）
      const afterHourState = await page.evaluate(() => {
        const containers = document.querySelectorAll('.datetimepicker.dropdown-menu');
        for (const c of containers) {
          const style = getComputedStyle(c);
          if (style.display !== 'none' && c.offsetParent !== null) {
            return {
              hoursDisplay: c.querySelector('.datetimepicker-hours') ? getComputedStyle(c.querySelector('.datetimepicker-hours')).display : 'not found',
              minutesDisplay: c.querySelector('.datetimepicker-minutes') ? getComputedStyle(c.querySelector('.datetimepicker-minutes')).display : 'not found',
              inputVal: c.querySelector('input')?.value || ''
            };
          }
        }
        return { error: 'no visible container' };
      });
      process.stderr.write(`[debug] 点击小时后视图状态: ${JSON.stringify(afterHourState)}\n`);
    } else {
      process.stderr.write(`[warn] 未找到小时 ${hours} 坐标: ${JSON.stringify(hourCellCoords)}\n`);
    }

    // ── Step 2c: 在可见容器中找到分钟单元格并点击 ──
    // 大鱼号 datetimepicker 分钟格式为 "H:MM"（如 "7:00", "7:05"），不是纯数字 "0"
    // 需要同时匹配多种格式
    const minuteCellCoords = await page.evaluate(({ targetM, targetH }) => {
      const containers = document.querySelectorAll('.datetimepicker.dropdown-menu');
      for (const c of containers) {
        const style = getComputedStyle(c);
        if (style.display !== 'none' && c.offsetParent !== null) {
          const minutesView = c.querySelector('.datetimepicker-minutes');
          if (!minutesView || getComputedStyle(minutesView).display === 'none') {
            return { error: 'minutes view not visible' };
          }
          // 构造多种可能的格式
          const hStr = String(targetH);
          const hStrPadded = String(targetH).padStart(2, '0');
          const mStr = String(targetM);
          const mStrPadded = String(targetM).padStart(2, '0');
          const targetTexts = [
            `${hStr}:${mStrPadded}`,   // "7:00"
            `${hStrPadded}:${mStrPadded}`, // "07:00"
            `${hStr}:${mStr}`,         // "7:0"
            mStr,                       // "0"
            mStrPadded,                 // "00"
          ];
          // 搜索所有可能包含分钟的元素
          const allEls = minutesView.querySelectorAll('td, span, a, div, li');
          for (const el of allEls) {
            const t = el.textContent?.trim();
            if (!t || t.length > 10) continue; // 跳过过长文本（父容器）
            if (targetTexts.includes(t)) {
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }
          }
          // 备选：在整个容器中搜索
          const containerEls = c.querySelectorAll('td, span, a');
          for (const el of containerEls) {
            const t = el.textContent?.trim();
            if (!t || t.length > 10) continue;
            if (targetTexts.includes(t)) {
              const r = el.getBoundingClientRect();
              if (r.width > 0 && r.height > 0) return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
            }
          }
          return { error: 'minute cell not found', targetM, targetTexts, sampleTexts: Array.from(allEls).filter(e => e.textContent?.trim().length <= 10).slice(0, 10).map(e => e.textContent?.trim()) };
        }
      }
      return { error: 'no visible datetimepicker' };
    }, { targetM: targetMinuteSlot, targetH: hours });

    process.stderr.write(`[debug] 分钟 ${targetMinuteSlot} 坐标: ${JSON.stringify(minuteCellCoords)}\n`);

    if (minuteCellCoords.x) {
      await page.mouse.click(minuteCellCoords.x, minuteCellCoords.y);
      await sleep(1500, 2500);
    } else {
      process.stderr.write(`[warn] 未找到分钟 ${targetMinuteSlot} 坐标: ${JSON.stringify(minuteCellCoords)}\n`);
    }

    // ── 关闭弹窗 ──
    await page.evaluate(() => {
      const containers = document.querySelectorAll('.datetimepicker.dropdown-menu');
      containers.forEach(c => { c.style.display = 'none'; c.classList.remove('open'); });
      const mask = document.querySelector('.widgets-datepicker-m_mask');
      if (mask) mask.style.display = 'none';
    });
    await page.keyboard.press('Escape');
    await sleep(500, 1000);

    // 获取最终 input 值
    const finalInputVal = await page.evaluate(() => {
      const pickers = document.querySelectorAll('.widgets-datepicker-m');
      for (const p of pickers) {
        if (p.offsetParent !== null) {
          const inp = p.querySelector('input');
          if (inp) return inp.value;
        }
      }
      const inputs = document.querySelectorAll('.widgets-datepicker-m input');
      return inputs.length > 0 ? inputs[inputs.length - 1].value : null;
    });
    process.stderr.write(`[debug] 选择时间后 input 值: ${finalInputVal}\n`);

  }
  process.stderr.write(`[info] 目标定时时间: ${year}-${String(month).padStart(2,"0")}-${String(day).padStart(2,"0")} ${String(hours).padStart(2,"0")}:${String(targetMinuteSlot).padStart(2,"0")}\n`);

  // 构造期望的值（中国格式）
  const expectedCnVal = `${year}年${String(month).padStart(2,"0")}月${String(day).padStart(2,"0")}日 ${String(hours).padStart(2,"0")}:${String(targetMinuteSlot).padStart(2,"0")}`;
  process.stderr.write(`[debug] 期望的日期时间值: ${expectedCnVal}\n`);

  // 检查当前 input 值
  const currentInputValue = await page.evaluate(() => {
    const inputs = document.querySelectorAll(".widgets-datepicker-m input");
    let targetInput = null;
    const pickers = document.querySelectorAll(".widgets-datepicker-m");
    for (const p of pickers) {
      if (p.offsetParent !== null) {
        const inp = p.querySelector("input");
        if (inp) { targetInput = inp; break; }
      }
    }
    if (!targetInput && inputs.length > 0) targetInput = inputs[inputs.length - 1];
    return targetInput ? { value: targetInput.value, exists: true } : { exists: false };
  });

  process.stderr.write(`[debug] 当前 input 值: ${currentInputValue.value || 'N/A'}\n`);

  // 如果值不正确，尝试修正
  if (!currentInputValue.exists) {
    process.stderr.write('[warn] 未找到日期时间 input 元素\n');
  } else if (currentInputValue.value !== expectedCnVal) {
    process.stderr.write('[info] 输入框值与期望不符，尝试修正...\n');

    // 尝试通过 native setter 设置值（不依赖 jQuery）
    const fixSuccess = await page.evaluate(({ expectedVal }) => {
      const inputs = document.querySelectorAll(".widgets-datepicker-m input");
      let targetInput = null;
      const pickers = document.querySelectorAll(".widgets-datepicker-m");
      for (const p of pickers) {
        if (p.offsetParent !== null) {
          const inp = p.querySelector("input");
          if (inp) { targetInput = inp; break; }
        }
      }
      if (!targetInput && inputs.length > 0) targetInput = inputs[inputs.length - 1];
      if (!targetInput) return false;

      // 使用 native setter
      const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      nativeSetter.call(targetInput, expectedVal);

      // 触发必要事件
      targetInput.dispatchEvent(new Event("input", { bubbles: true }));
      targetInput.dispatchEvent(new Event("change", { bubbles: true }));

      return targetInput.value === expectedVal;
    }, { expectedVal: expectedCnVal });

    if (fixSuccess) {
      process.stderr.write('[info] 已通过 native setter 修正输入框值\n');
    } else {
      process.stderr.write('[warn] native setter 修正失败\n');
    }
  } else {
    process.stderr.write('[info] 输入框值正确，无需修正\n');
  }

  // 关闭 datetimepicker 弹窗
  await sleep(1000, 1500);
  await page.evaluate(() => {
    // 关闭 datetimepicker 下拉菜单
    const dropdowns = document.querySelectorAll('.datetimepicker.dropdown-menu');
    dropdowns.forEach(d => { d.style.display = 'none'; d.classList.remove('open'); });

    // 关闭蒙版
    const mask = document.querySelector('.widgets-datepicker-m_mask');
    if (mask) mask.style.display = 'none';

    // 隐藏所有视图
    ['days', 'hours', 'minutes', 'months', 'years'].forEach(v => {
      const el = document.querySelector(`.datetimepicker-${v}`);
      if (el) el.style.display = 'none';
    });
  });

  // 按 Escape 关闭任何可能的弹窗
  await page.keyboard.press('Escape');
  await sleep(500, 1000);

  // 最终验证
  const finalVerification = await page.evaluate(() => {
    const inputs = document.querySelectorAll(".widgets-datepicker-m input");
    let targetInput = null;
    const pickers = document.querySelectorAll(".widgets-datepicker-m");
    for (const p of pickers) {
      if (p.offsetParent !== null) {
        const inp = p.querySelector("input");
        if (inp) { targetInput = inp; break; }
      }
    }
    if (!targetInput && inputs.length > 0) targetInput = inputs[inputs.length - 1];

    return {
      value: targetInput ? targetInput.value : null,
      // 检查是否有任何弹窗仍然可见
      anyPopupVisible: !!document.querySelector('.datetimepicker.dropdown-menu[style*="block"]') ||
                       !!document.querySelector('.widgets-datepicker-m_mask[style*="block"]')
    };
  });

  process.stderr.write(`[debug] 最终验证 - 输入框值: ${finalVerification.value}\n`);
  process.stderr.write(`[debug] 最终验证 - 弹窗状态: ${finalVerification.anyPopupVisible ? '仍然可见' : '已关闭'}\n`);

  if (finalVerification.value && finalVerification.value.includes(String(day))) {
    process.stderr.write("[info] 日期时间设置验证通过 ✅\n");
  } else {
    process.stderr.write(`[warn] 日期时间设置验证未通过，当前值: ${finalVerification.value}\n`);
  }

  try { await page.screenshot({ path: "/tmp/dayu-schedule-step3-done.png", fullPage: false }); } catch {}
  // ── 第四步pre：同步 datetimepicker 内部状态 ──
  // 核心修复：即使 input 值正确，datetimepicker 的内部 Date 对象可能未同步
  // 大鱼号提交时使用内部 Date 验证时间范围（2-168小时），必须同步
  // 解决方案：通过 jQuery API $(input).datetimepicker('date', targetDate) 同步
  process.stderr.write('[info] 同步 datetimepicker 内部状态...\n');

  const dpSyncResult = await page.evaluate(({ targetYear, targetMonth, targetDay, targetHour, targetMinute }) => {
    const targetDate = new Date(targetYear, targetMonth - 1, targetDay, targetHour, targetMinute);
    const result = { success: false };

    if (!window.jQuery) {
      result.error = 'jQuery 未加载';
      return result;
    }

    // 查找 datetimepicker 实例 — 遍历所有可能的 jQuery data key
    const possibleKeys = ['datetimepicker', 'DateTimePicker', 'bs.datetimepicker', 'datetimePicker'];
    let dpInputElement = null;

    // 在 input 上查找
    const allInputs = document.querySelectorAll('.widgets-datepicker-m input');
    for (const inp of allInputs) {
      const $inp = window.jQuery(inp);
      for (const key of possibleKeys) {
        if ($inp.data(key)) {
          dpInputElement = inp;
          result.foundKey = key;
          break;
        }
      }
      if (dpInputElement) break;
    }

    // 在父容器上查找
    if (!dpInputElement) {
      const pickers = document.querySelectorAll('.widgets-datepicker-m');
      for (const p of pickers) {
        const $p = window.jQuery(p);
        for (const key of possibleKeys) {
          if ($p.data(key)) {
            dpInputElement = p.querySelector('input');
            result.foundKey = key;
            break;
          }
        }
        if (dpInputElement) break;
      }
    }

    if (!dpInputElement) {
      result.error = '未找到 datetimepicker 实例';
      return result;
    }

    // 通过 jQuery API 设置日期 — 这会同时更新内部 Date 和 input 值
    try {
      window.jQuery(dpInputElement).datetimepicker('date', targetDate);
      result.success = true;
      result.value = dpInputElement.value;
    } catch (e) {
      result.error = e.message;
      // 兜底：直接修改 _date 属性
      try {
        const key = result.foundKey;
        const inst = window.jQuery(dpInputElement).data(key);
        if (inst && inst._date) {
          inst._date = targetDate;
          result.fallback = '_date patched';
          result.success = true;
        }
      } catch (e2) {
        result.fallbackError = e2.message;
      }
    }

    return result;
  }, {
    targetYear: year,
    targetMonth: month,
    targetDay: day,
    targetHour: hours,
    targetMinute: targetMinuteSlot
  });

  if (dpSyncResult.success) {
    process.stderr.write(`[info] datetimepicker 内部状态已同步 ✅ (key=${dpSyncResult.foundKey || 'unknown'})\n`);
  } else {
    process.stderr.write(`[warn] datetimepicker 同步失败: ${dpSyncResult.error || 'unknown'}，依赖 input 值\n`);
  }

  

// ── 第四步：最终验证 + 点击「发表」提交 ──



  await sleep(1000, 2000);

  const pickerValue = await page.evaluate(() => {
    const inputs = document.querySelectorAll(".widgets-datepicker-m input");
    let targetInput = null;
    const pickers = document.querySelectorAll(".widgets-datepicker-m");
    for (const p of pickers) {
      if (p.offsetParent !== null) {
        const inp = p.querySelector("input");
        if (inp) { targetInput = inp; break; }
      }
    }
    if (!targetInput && inputs.length > 0) targetInput = inputs[inputs.length - 1];
    return targetInput ? targetInput.value : null;
  });
  process.stderr.write(`[debug] 日期选择器当前值: ${pickerValue}\n`);

  if (pickerValue && !String(pickerValue).includes("NaN") && pickerValue.includes(String(day))) {
    process.stderr.write("[info] 最终验证: 日期正确 ✅\n");
  } else {
    process.stderr.write(`[warn] 最终验证: 日期选择器值异常 (${pickerValue})\n`);
  }

  try { await page.screenshot({ path: '/tmp/dayu-schedule-step4-verify.png', fullPage: false }); } catch {}

  // ── 第四步a：选择「信息来源」（必填项）+ 切换「单封面」──

  process.stderr.write('[info] 检查并设置信息来源 + 封面模式...\n');

  try {

    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

    await sleep(500, 1000);



    // 切换为「单封面」模式（用坐标点击，和定时发布radio同一策略）

    let coverModeSet = null;

    const coverCoords = await page.evaluate(() => {

      // 找"单封面"文字附近的 .w-radio 圆圈

      const allEls = document.querySelectorAll('*');

      for (const el of allEls) {

        const t = el.textContent?.trim() || '';

        // 匹配"单封面"文字（排除包含三封面的父元素）

        if (t === '单封面' && el.children.length === 0 && el.offsetParent !== null) {

          // 找同级或邻近的 .w-radio

          const parent = el.parentElement;

          if (parent) {

            const wRadio = parent.querySelector('.w-radio') || parent.previousElementSibling?.querySelector('.w-radio') || parent.closest('[class*="option"]')?.querySelector('.w-radio');

            if (wRadio) {

              const r = wRadio.getBoundingClientRect();

              if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };

            }

            // 直接点"单封面"文字本身

            const r = el.getBoundingClientRect();

            if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };

          }

        }

      }

      return null;

    });



    if (coverCoords) {

      process.stderr.write(`[info] 单封面坐标: (${Math.round(coverCoords.x)}, ${Math.round(coverCoords.y)})\n`);

      await page.mouse.click(coverCoords.x, coverCoords.y);

      coverModeSet = '单封面(坐标)';

    } else {

      process.stderr.write('[warn] 未找到单封面坐标\n');

    }

    if (coverModeSet) {

      process.stderr.write(`[info] 封面模式: ${coverModeSet}\n`);

    } else {

      process.stderr.write('[warn] 未找到"单封面"选项\n');

    }

    await sleep(500, 1000);



    // 选择信息来源为 AI生成

    const sourceSelected = await page.evaluate(() => {

      const aiRadio = document.querySelector('input[type="radio"][value="AI生成"]');

      if (aiRadio) { aiRadio.click(); return 'AI生成'; }

      return null;

    });

    if (sourceSelected) process.stderr.write(`[info] 信息来源: ${sourceSelected}\n`);

  } catch (err) {

    process.stderr.write(`[warn] 设置信息来源/封面失败: ${err.message}\n`);

  }



  // ── 第四步b：点击「发表」→ 等「文章预览」弹窗 → 点「确认发表」──

  process.stderr.write('[info] 点击"发表"按钮提交...\n');



  // 滚动到底部确保操作栏可见

  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));

  await sleep(1000, 1500);



  // 用坐标方式点击「发表」（模拟真实鼠标事件，和日期选择器同一策略）

  const btnCoords = await page.evaluate(() => {

    const buttons = Array.from(document.querySelectorAll('button'));

    for (const btn of buttons) {

      if (btn.textContent?.trim() === '发表') {

        const r = btn.getBoundingClientRect();

        if (r.width > 0 && r.height > 0) return { x: r.left + r.width / 2, y: r.top + r.height / 2 };

      }

    }

    return null;

  });



  if (btnCoords) {

    process.stderr.write(`[info] "发表"按钮坐标: (${Math.round(btnCoords.x)}, ${Math.round(btnCoords.y)})\n`);

    await page.mouse.click(btnCoords.x, btnCoords.y);

  } else {

    process.stderr.write('[warn] 未找到"发表"按钮坐标，用locator方式\n');

    const publishBtn = page.locator('button:has-text("发表")').first();

    await publishBtn.click({ force: true, timeout: 10000 });

  }



  // 截图：点完后立刻看页面状态

  await sleep(2000, 3000);

  try { await page.screenshot({ path: '/tmp/dayu-schedule-after-publish.png', fullPage: false }); } catch {}



  // 等待并点击「确认发表」（定时发布的文章预览弹窗）

  let confirmed = false;

  try {

    const confirmBtn = page.locator('button:has-text("确认发表")');

    await confirmBtn.waitFor({ state: 'visible', timeout: 15000 });

    await sleep(500, 1000);

    await confirmBtn.click({ timeout: 8000 });

    confirmed = true;

    process.stderr.write('[info] 已点击"确认发表"\n');

  } catch (err) {

    process.stderr.write(`[warn] 未等到"确认发表": ${err.message}\n`);

  }



  if (!confirmed) {

    // 兜底：找任何可见的确认类按钮

    for (const text of ['确定', '确认', '提交']) {

      try {

        const btn = page.locator(`button:has-text("${text}")`).first();

        if (await btn.count() > 0 && await btn.isVisible().catch(() => false)) {

          await btn.click({ timeout: 5000 });

          confirmed = true;

          process.stderr.write(`[info] 已点击"${text}"（兜底）\n`);

          break;

        }

      } catch {}

    }

  }



  await sleep(3000, 5000);



  // ── 第五步：结果校验（区分真正成功 vs 被服务端拒绝）──

  const submitUrl = page.url();

  process.stderr.write(`[debug] 提交后URL: ${submitUrl}\n`);



  // 截图留档

  try { await page.screenshot({ path: '/tmp/dayu-schedule-final.png', fullPage: false }); } catch {}



  // 收集所有可见提示（toast / 错误消息）

  const allMessages = await page.evaluate(() => {

    const msgs = [];

    // toast 类提示

    document.querySelectorAll('[class*="toast"], [class*="message"], [class*="notice"], [class*="notification"], [class*="alert"], [class*="tip"]').forEach(el => {

      const t = el.textContent?.trim();

      if (t && t.length < 200 && el.offsetParent !== null) msgs.push({ type: 'toast', text: t });

    });

    // 页面内联错误（红色文字等）

    document.querySelectorAll('[class*="error"], [class*="warn"], [style*="color:red"]').forEach(el => {

      const t = el.textContent?.trim();

      if (t && t.length < 200 && t.length > 0) msgs.push({ type: 'error', text: t.slice(0, 100) });

    });

    return msgs;

  });



  // 判断是否成功

  let submitSuccess = true;

  let failReason = '';



  // 1. 检查错误关键词

  const errorKeywords = ['请选择', '失败', '错误', '不能为空', '必填', '请填写', '格式不正确', '审核不通过', '发布失败'];

  for (const msg of allMessages) {

    for (const kw of errorKeywords) {

      if (msg.text.includes(kw)) {

        submitSuccess = false;

        failReason = msg.text;

        process.stderr.write(`[error] 提交被拒绝: ${msg.text} (来源: ${msg.type})\n`);

        break;

      }

    }

    if (!submitSuccess) break;

  }



  // 2. 检查 URL 是否跳转（定时发布提交成功后页面应跳离 /write 编辑页）

  if (submitSuccess) {

    if (!submitUrl.includes('/write')) {

      process.stderr.write(`[info] URL已跳转到 ${submitUrl}，定时发布提交成功 ✅\n`);

    } else {

      // 页面未跳转说明"确认发表"未真正提交（弹窗未点中 / 平台静默拒绝），绝不能当成功
      throw new Error('定时发布提交后页面未跳转（仍停留在编辑页），疑似未真正提交，请人工核查大鱼号后台');

    }

  }



  // 最终截图

  try { await page.screenshot({ path: '/tmp/dayu-schedule-final.png', fullPage: false }); } catch {}



  process.stderr.write(`[info] 定时发布流程完成 (success=${submitSuccess})\n`);



  if (!submitSuccess) {

    throw new Error(`定时发布提交失败: ${failReason}`);

  }



  return { success: true, action: 'scheduled' };

}



async function setCover(page, coverPath) {

  try {

    const paths = coverPath.split(',').map(p => p.trim()).filter(Boolean);



    // 点击封面上传区域

    const coverArea = page.locator('[class*="cover"] [class*="upload"], [class*="cover"] [class*="add"]').first();

    await coverArea.click({ timeout: 5000 });

    await sleep(1000, 2000);



    // 触发文件选择

    const [fileChooser] = await Promise.all([

      page.waitForEvent('filechooser', { timeout: 10000 }),

      page.locator('text=本地上传').first().click({ timeout: 5000 }),

    ]);



    if (fileChooser) {

      await fileChooser.setFiles(paths);

      await sleep(3000, 5000);

    }



    // 确认

    const confirmBtn = page.locator('button:has-text("确定"), button:has-text("确认")').first();

    await confirmBtn.click({ timeout: 5000 }).catch(() => {});

    await sleep(1000, 2000);



    process.stderr.write('[info] 封面图已上传\n');

  } catch (err) {

    process.stderr.write(`[warn] 封面上传失败: ${err.message}\n`);

  }

}

