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
        const btn = page.locator('#cvat-oss-import-button'); await btn.waitFor({ timeout: 20000 });
        // 1) style check vs neighbour "+" button
        const style = await page.evaluate(() => {
            const ours = document.querySelector('#cvat-oss-import-button');
            const plus = document.querySelector('.cvat-create-task-dropdown');
            const g = (e) => { const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return { bg: s.backgroundColor, color: s.color, radius: s.borderRadius, height: Math.round(r.height), y: Math.round(r.y), cls: e.className.toString().slice(0, 80) }; };
            return { ours: g(ours), plus: g(plus) };
        });
        console.log('style:', JSON.stringify(style));
        assert.ok(style.ours.cls.includes('css-'), 'has antd scope class');
        assert.equal(style.ours.height, 32, 'button height matches CVAT');
        assert.ok(Math.abs(style.ours.y - style.plus.y) <= 2, 'vertically aligned with + button');
        await page.screenshot({ path: path.join(__dirname, 'oss-btn-fixed.png'), clip: { x: 1000, y: 40, width: 600, height: 160 } });

        // 2) folder checkbox
        await btn.click();
        const dialog = page.locator('#cvat-oss-import-dialog'); await dialog.waitFor();
        await page.waitForFunction(() => document.querySelector('#cvat-oss-import-dialog [data-role=list] input[type=checkbox]'), undefined, { timeout: 30000 });
        const rows = await dialog.locator('[data-role=list] tr').evaluateAll((trs) => trs.map((tr) => ({ text: tr.innerText.replace(/\s+/g, ' ').trim(), disabled: tr.querySelector('input[type=checkbox]').disabled })));
        console.log('rows:', JSON.stringify(rows.slice(0, 8)));
        assert.ok(rows.every((r) => r.disabled === false), 'folder checkboxes enabled');
        // find the 原始图片 folder row checkbox
        const folderRow = dialog.locator('[data-role=list] tr').filter({ hasText: '📁 原始图片/' });
        await folderRow.locator('input[type=checkbox]').check();
        console.log('selection:', await dialog.locator('[data-role=selection]').innerText());
        assert.match(await dialog.locator('[data-role=selection]').innerText(), /1 个文件夹/);
        await page.screenshot({ path: path.join(__dirname, 'oss-folder-selected.png') });
        await dialog.locator('[data-role=import]').click();
        await page.waitForFunction(() => /完成：|失败：/.test(document.querySelector('#cvat-oss-import-dialog [data-role=log]').textContent), undefined, { timeout: 300000 });
        const log = await dialog.locator('[data-role=log]').innerText();
        console.log('log tail:', log.replace(/\n+/g, ' | ').slice(-300));
        assert.match(log, /完成：/);
        const tasks = await (await ctx.request.get(base + '/api/tasks?page_size=100')).json();
        const created = tasks.results.filter((t) => t.name === '原始图片');
        console.log('created folder task:', created.map((t) => ({ id: t.id, size: t.size, mode: t.mode })));
        assert.equal(created.length, 1); assert.equal(created[0].size, 1071);
        fs.writeFileSync(path.join(__dirname, 'oss-folder-result.json'), JSON.stringify({ task: created[0].id, size: created[0].size, mode: created[0].mode, style, errors }, null, 2));
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
})().catch((e) => { console.error(e.stack); process.exit(1); });
