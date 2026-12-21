const { chromium } = require('/home/xinrun/pi-web/node_modules/playwright');
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const base = 'https://cvat.lxrserver.xyz';
const creds = Object.fromEntries(fs.readFileSync('/home/xinrun/cvat/.credentials', 'utf8').trim().split('\n').map((l) => l.split('=')));
(async () => {
    const browser = await chromium.launch({ headless: true, executablePath: '/home/xinrun/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell', args: ['--no-sandbox'] });
    try {
        const ctx = await browser.newContext({ viewport: { width: 1600, height: 1100 } });
        await ctx.request.post(base + '/api/auth/login', { data: { username: 'cvatadmin', password: creds.password }, headers: { Accept: 'application/vnd.cvat+json' } });
        const page = await ctx.newPage(); const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(base + '/tasks'); await page.waitForTimeout(4000);
        const btn = page.locator('#cvat-oss-import-button'); await btn.waitFor({ timeout: 20000 });
        await btn.click();
        const dialog = page.locator('#cvat-oss-import-dialog'); await dialog.waitFor();
        await page.waitForFunction(() => document.querySelector('#cvat-oss-import-dialog [data-role=list] table'), undefined, { timeout: 30000 });
        const rootText = await dialog.locator('[data-role=list]').innerText();
        const info = await dialog.locator('[data-role=storage-info]').innerText();
        console.log('storage:', info);
        console.log('root entries:', rootText.replace(/\n+/g, ' | ').slice(0, 300));
        assert.match(rootText, /已处理视频/); assert.match(rootText, /手术视频2/);
        await page.screenshot({ path: path.join(__dirname, 'oss-import-root.png') });
        // enter 原始图片 folder
        await dialog.getByText('📁 原始图片/').click();
        await page.waitForTimeout(2500);
        const filesText = await dialog.locator('[data-role=list]').innerText();
        console.log('folder entries sample:', filesText.replace(/\n+/g, ' | ').slice(0, 200));
        assert.match(filesText, /0001\.jpg/);
        const checks = dialog.locator('[data-role=list] input[type=checkbox]');
        const n = await checks.count(); console.log('checkboxes:', n);
        for (let i = 0; i < 3; i++) await checks.nth(i).check();
        console.log('selection:', await dialog.locator('[data-role=selection]').innerText());
        await dialog.locator('[data-role=import]').click();
        await page.waitForFunction(() => /完成：|失败：/.test(document.querySelector('#cvat-oss-import-dialog [data-role=log]').textContent), undefined, { timeout: 300000 });
        const log = await dialog.locator('[data-role=log]').innerText();
        console.log('log:', log.replace(/\n+/g, ' | ').slice(-500));
        assert.match(log, /完成：/);
        await page.screenshot({ path: path.join(__dirname, 'oss-import-done.png') });
        // verify created task(s)
        const tasks = await (await ctx.request.get(base + '/api/tasks?page_size=100')).json();
        const created = tasks.results.filter((t) => t.name === '0001' || t.name === '0002' || t.name === '0003').map((t) => t.id);
        console.log('created tasks:', created);
        fs.writeFileSync(path.join(__dirname, 'oss-import-result.json'), JSON.stringify({ created, log: log.slice(-400), errors }, null, 2));
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
})().catch((e) => { console.error(e.stack); process.exit(1); });
