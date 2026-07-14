  // 4.1 选择日期
  const dateText = `${month}月${day}日`;
  const dateTrigger = await page.evaluate(() => {
    const all = document.querySelectorAll('div, span');
    for (const e of all) {
      const text = e.textContent?.trim() || '';
      const r = e.getBoundingClientRect();
      if (r.width > 50 && r.height > 20 && text.match(/^\d{1,2}月\d{1,2}日$/)) {
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, text };
      }
    }
    return null;
  });
  if (dateTrigger) {
    process.stderr.write(`[info] 找到日期下拉: "${dateTrigger.text}"\n`);
    // 日期通常在当前视图内，直接点击即可
    const dateOk = await selectDropdown(page, dateTrigger.text, dateText, 'direct');
    if (!dateOk) process.stderr.write(`[warn] 日期选择可能失败: ${dateText}\n`);
  }

  // 4.2 选择小时
  const hourText = `${hours}点`;
  const hourTrigger = await page.evaluate(() => {
    const all = document.querySelectorAll('div, span');
    for (const e of all) {
      const text = e.textContent?.trim() || '';
      const r = e.getBoundingClientRect();
      if (r.width > 40 && r.height > 20 && text.match(/^\d{1,2}点$/)) {
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, text };
      }
    }
    return null;
  });
  if (hourTrigger) {
    process.stderr.write(`[info] 找到小时下拉: "${hourTrigger.text}"\n`);
    // 获取当前小时数值，计算需要按多少次方向键
    const currentHour = parseInt(hourTrigger.text.replace(/[^0-9]/g, ''), 10);
    const targetHour = hours;
    let hourStrategy;
    if (targetHour >= currentHour) {
      hourStrategy = `down:${targetHour - currentHour}`;
    } else {
      hourStrategy = `up:${currentHour - targetHour}`;
    }
    const hourOk = await selectDropdown(page, hourTrigger.text, hourText, hourStrategy);
    if (!hourOk) process.stderr.write(`[warn] 小时选择可能失败: ${hourText}\n`);
  }

  // 4.3 选择分钟 —— 直接操作 cheetah-select 下拉选项
  // 策略：点击触发器展开 → 用 locator 查找下拉选项并点击
  const minuteInterval = Math.floor(minutes / 5) * 5;
  const minText1 = `${minuteInterval}分`;
  const minText2 = `${String(minuteInterval).padStart(2, '0')}分`;
  const minText3 = `${minuteInterval}`;
  const minText4 = `${String(minuteInterval).padStart(2, '0')}`;
  const allMinTexts = [minText1, minText2, minText3, minText4];

  process.stderr.write(`[info] 目标分钟文本: ${allMinTexts.join(' / ')}\n`);

  // 找到分钟下拉触发器并点击展开
  const minuteTrigger = await page.evaluate(() => {
    const all = document.querySelectorAll('div, span');
    for (const e of all) {
      const text = e.textContent?.trim() || '';
      const r = e.getBoundingClientRect();
      if (r.width > 30 && r.height > 15 && text.match(/^\d{1,2}分$/)) {
        return { x: r.left + r.width / 2, y: r.top + r.height / 2, text };
      }
    }
    return null;
  });

  if (!minuteTrigger) {
    process.stderr.write('[warn] 未找到分钟触发器，跳过分钟选择\n');
  } else {
    process.stderr.write(`[info] 找到分钟下拉: "${minuteTrigger.text}"，开始选择\n`);

    // 点击触发器展开下拉
    await page.mouse.click(minuteTrigger.x, minuteTrigger.y);
    await sleep(1500, 2000);

    // 用 evaluate 内遍历所有可见元素，点击匹配目标的选项
    const clickResult = await page.evaluate((targets) => {
      // cheetah-select 下拉选项通常渲染在 body 末尾，class 含 dropdown/menu/item
      const all = Array.from(document.querySelectorAll('*'));
      for (const el of all) {
        const t = (el.textContent || '').trim();
        if (!t || t.length > 10) continue;
        if (!targets.some(tg => t === tg || t === tg + '分')) continue;
        // 必须是可见的
        const r = el.getBoundingClientRect();
        if (r.width < 5 || r.height < 5) continue;
        if (el.offsetParent === null && el.getBoundingClientRect().width === 0) continue;
        el.scrollIntoView({ block: 'center' });
        el.click();
        return { ok: true, clicked: t, tag: el.tagName, class: el.className?.slice(0, 60) };
      }
      return { ok: false, msg: '未找到匹配的选项元素' };
    }, allMinTexts);

    if (clickResult.ok) {
      process.stderr.write(`[info] 已点击分钟选项: ${clickResult.clicked} (${clickResult.tag})\n`);
      await sleep(800, 1200);
    } else {
      process.stderr.write(`[warn] 直接点击选项失败: ${clickResult.msg}，尝试键盘导航\n`);
      // 备用：键盘导航（Home → ArrowDown → Enter）
      await page.keyboard.press('Home');
      await sleep(300, 500);
      for (let i = 0; i < minuteInterval / 5; i++) {
        await page.keyboard.press('ArrowDown');
        await sleep(100, 200);
      }
      await page.keyboard.press('Enter');
      await sleep(800, 1200);
    }

    // 验证分钟选择结果
    const verifyMinute = await page.evaluate(() => {
      const all = document.querySelectorAll('div, span');
      for (const e of all) {
        const text = e.textContent?.trim() || '';
        const r = e.getBoundingClientRect();
        if (r.width > 30 && r.height > 15 && text.match(/^\d{1,2}分$/)) {
          return text;
        }
      }
      return null;
    });

    if (verifyMinute && allMinTexts.some(t => verifyMinute === t || verifyMinute.replace('分', '') === String(minuteInterval))) {
      process.stderr.write(`[info] 分钟选择成功: ${verifyMinute}\n`);
    } else {
      process.stderr.write(`[warn] 分钟选择验证失败: 当前="${verifyMinute}", 预期="${allMinTexts.join(' / ')}"\n`);
    }
  }
