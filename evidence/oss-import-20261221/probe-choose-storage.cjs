const { chromium } = require('/home/xinrun/pi-web/node_modules/playwright');
const fs = require('fs'), path = require('path');
const base = 'https://cvat.lxrserver.xyz';
const creds = Object.fromEntries(fs.readFileSync('/home/xinrun/cvat/.credentials', 'utf8').trim().split('\n').map((l) => l.split('=')));
(async () => {
    const browser = await chromium.launch({ headless: true, executablePath: '/home/xinrun/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell', args: ['--no-sandbox'] });
    try {
        const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
        await ctx.request.post(base + '/api/auth/login', { data: { username: 'cvatadmin', password: creds.password }, headers: { Accept: 'application/vnd.cvat+json' } });
        const page = await ctx.newPage(); const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(base + '/tasks/create'); await page.waitForTimeout(4000);
        await page.getByRole('tab', { name: 'Cloud storage' }).click();
        await page.waitForTimeout(1500);
        // the storage picker is the ant-select under 'Select cloud storage'
        const selects = page.locator('.ant-select');
        console.log('selects', await selects.count(), await selects.allInnerTexts());
        await selects.nth(1).click();
        await page.waitForTimeout(500);
        console.log('options:', await page.locator('.ant-select-dropdown:visible .ant-select-item-option').allInnerTexts());
        await page.locator('.ant-select-dropdown:visible .ant-select-item-option').first().click();
        await page.waitForTimeout(4000);
        await page.screenshot({ path: path.join(__dirname, 'storage-files.png') });
        console.log((await page.locator('body').innerText()).replace(/\n+/g, ' | ').slice(400, 2000));
        console.log('errors', errors);
    } finally { await browser.close(); }
})().catch((e) => { console.error(e.stack); process.exit(1); });
