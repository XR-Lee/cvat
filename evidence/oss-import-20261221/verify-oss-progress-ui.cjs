const { chromium } = require('/home/xinrun/pi-web/node_modules/playwright');
const fs = require('fs'), path = require('path'), assert = require('node:assert/strict');
const base = 'https://cvat.lxrserver.xyz';
const creds = Object.fromEntries(fs.readFileSync('/home/xinrun/cvat/.credentials', 'utf8').trim().split('\n').map((l) => l.split('=')));
(async () => {
    const browser = await chromium.launch({ headless: true, executablePath: '/home/xinrun/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell', args: ['--no-sandbox'] });
    try {
        const ctx = await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 });
        await ctx.request.post(base + '/api/auth/login', { data: { username: 'cvatadmin', password: creds.password }, headers: { Accept: 'application/vnd.cvat+json' } });
        const page = await ctx.newPage(); const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.goto(base + '/tasks'); await page.waitForTimeout(4000);
        await page.locator('#cvat-oss-import-button').click();
        const dialog = page.locator('#cvat-oss-import-dialog'); await dialog.waitFor();
        await page.waitForFunction(() => document.querySelector('#cvat-oss-import-dialog [data-role=list] input'), undefined, { timeout: 30000 });
        // 0) no selection: import button is disabled (no silent click)
        assert.equal(await dialog.locator('[data-role=import]').isDisabled(), true, 'import disabled until something is selected');
        // 1) select a small folder (frames_wh? root only; use 原始图片/ = 1071 files, ~18 s)
        const row = dialog.locator('[data-role=list] tr').filter({ hasText: '📁 原始图片/' });
        await row.locator('input[type=checkbox]').check();
        await dialog.locator('[data-role=import]').click();
        await page.waitForTimeout(1200);
        const during1 = {
            barHidden: await dialog.locator('[data-role=progress]').evaluate((e) => e.offsetParent === null),
            text: await dialog.locator('[data-role=progress-text]').innerText(),
            log: (await dialog.locator('[data-role=log]').innerText()).slice(0, 400),
            indeterminate: await dialog.locator('[data-role=progress]').evaluate((e) => !e.hasAttribute('value')),
            buttonDisabled: await dialog.locator('[data-role=import]').isDisabled(),
        };
        console.log('during (1.2s):', JSON.stringify(during1));
        assert.equal(during1.barHidden, false, 'progress bar visible while importing');
        assert.match(during1.text, /已完成 0\/1/);
        assert.match(during1.text, /已用/);
        assert.match(during1.log, /开始/);
        assert.equal(during1.buttonDisabled, true);
        await page.screenshot({ path: path.join(__dirname, 'oss-progress-running.png') });
        await page.waitForTimeout(4000);
        const during2 = await dialog.locator('[data-role=progress-text]').innerText();
        console.log('during (5.2s):', during2);
        assert.notEqual(during2, during1.text, 'elapsed / phase text updates while running');
        // wait for completion
        await page.waitForFunction(() => /全部完成/.test(document.querySelector('#cvat-oss-import-dialog [data-role=progress-text]').textContent), undefined, { timeout: 300000 });
        const final = { text: await dialog.locator('[data-role=progress-text]').innerText(), log: (await dialog.locator('[data-role=log]').innerText()).replace(/\n+/g, ' | ').slice(-400) };
        console.log('final:', JSON.stringify(final));
        assert.match(final.text, /全部完成 1\/1/);
        await page.screenshot({ path: path.join(__dirname, 'oss-progress-done.png') });
        const tasks = await (await ctx.request.get(base + '/api/tasks?page_size=100')).json();
        const created = tasks.results.filter((t) => t.name === '原始图片');
        console.log('created:', created.map((t) => ({ id: t.id, size: t.size })));
        assert.equal(created.length, 1);
        fs.writeFileSync(path.join(__dirname, 'oss-progress-result.json'), JSON.stringify({ during1, during2, final, created: created.map((t) => t.id), errors }, null, 2));
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
})().catch((e) => { console.error(e.stack); process.exit(1); });
