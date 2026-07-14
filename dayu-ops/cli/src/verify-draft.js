import { chromium } from 'playwright';
import { readFileSync } from 'fs';

async function main() {
  const cookies = JSON.parse(readFileSync('/Users/sunwenhuan/.dayu-ops/accounts/default/cookies.json', 'utf-8'));
  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addCookies(cookies);
  const page = await context.newPage();

  await page.goto('https://mp.dayu.com/dashboard/draft', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await new Promise(r => setTimeout(r, 5000));
  await page.screenshot({ path: '/tmp/dayu-draft-verify.png', fullPage: false });

  const drafts = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('tr, [class*="article-item"], [class*="draft-item"]')];
    return rows.map(el => {
      const title = el.querySelector('[class*="title"], td:nth-child(2)')?.textContent?.trim();
      return title || el.textContent?.slice(0, 80);
    }).filter(Boolean);
  });

  console.log('Drafts:', drafts.length);
  drafts.forEach((d, i) => console.log('  ' + (i + 1) + '. ' + d));

  await browser.close();
}

main().catch(console.error);
