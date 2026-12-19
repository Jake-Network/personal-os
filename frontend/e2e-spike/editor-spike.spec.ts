import { expect, type Page, test } from '@playwright/test';

// Synthetic content only. The gate APIs are answered here; nothing is saved and no backend runs.
// Korean input is simulated with Chromium's IME composition events. That exercises the editor's composition handling,
// not a real OS input method, so it does not replace the manual IME check.

type Node = { type: string; attrs?: Record<string, unknown>; content?: Node[]; text?: string; marks?: { type: string }[] };

const SESSION = { configured: true, authenticated: true, locked: false, csrf_token: 'spike', idle_timeout_seconds: 3600 };
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

async function open(page: Page) {
  await page.route('**/api/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/security/**', route => route.fulfill({ json: SESSION }));
  await page.route('**/api/locale', route => route.fulfill({ json: { timezone: 'Asia/Seoul' } }));
  // The dev server can restart once right after it first reports ready (see the config), so the first visit retries.
  await expect(async () => {
    await page.goto('/dev/editor-spike');
  }).toPass({ timeout: 45_000 });
  await expect(page.locator('.notes-editor')).toBeVisible();
}

const editor = (page: Page) => page.locator('.notes-editor');
const output = (page: Page) => page.getByTestId('spike-output');

async function documentJson(page: Page): Promise<Node> {
  await page.getByRole('button', { name: 'JSON (블록 ID 포함)' }).click();
  return JSON.parse(await output(page).innerText());
}

async function markdown(page: Page): Promise<string> {
  await page.getByRole('button', { name: '마크다운', exact: true }).click();
  return output(page).innerText();
}

/** "type:id" for each top-level block, in document order. */
const topBlocks = async (page: Page) => (await documentJson(page)).content!.map(node => `${node.type}:${node.attrs?.id}`);

function blockIds(node: Node, found: unknown[] = []): unknown[] {
  if (node.attrs && 'id' in node.attrs && node.type !== 'recordMention') found.push(node.attrs.id);
  node.content?.forEach(child => blockIds(child, found));
  return found;
}

async function expectUniqueBlockIds(page: Page) {
  const ids = blockIds(await documentJson(page));
  expect(ids.every(id => typeof id === 'string' && id.length > 0)).toBe(true);
  expect(new Set(ids).size).toBe(ids.length);
}

async function clear(page: Page) {
  await page.getByRole('button', { name: '비우기' }).click();
  await editor(page).click();
}

/** One composed syllable: the intermediate jamo states, then the commit. */
async function compose(page: Page, steps: string[]) {
  const session = await page.context().newCDPSession(page);
  for (const text of steps) await session.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  await session.send('Input.insertText', { text: steps[steps.length - 1] });
  await session.detach();
}

async function paste(page: Page, data: Record<string, string>) {
  await page.evaluate(items => {
    const transfer = new DataTransfer();
    for (const [type, value] of Object.entries(items)) transfer.setData(type, value);
    document.querySelector('.notes-editor')!.dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
  }, data);
}

/** The accessible names of the open suggestion menu's options. */
const optionNames = (page: Page) =>
  page
    .getByRole('listbox')
    .getByRole('option')
    .evaluateAll(options => options.map(option => option.getAttribute('aria-label')));

/** Pastes a file the way a browser does for a copied screenshot. */
async function pasteFile(page: Page, name: string, type: string) {
  await page.evaluate(
    ([fileName, fileType]) => {
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array([137, 80, 78, 71])], fileName, { type: fileType }));
      document
        .querySelector('.notes-editor')!
        .dispatchEvent(new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }));
    },
    [name, type],
  );
}

/** Drags the block's handle onto the top edge of the target block. */
async function dragBlock(page: Page, source: string, target: string) {
  await editor(page).locator(source).first().hover();
  const handle = page.locator('.block-drag-handle');
  await expect(handle).toBeVisible();
  const from = (await handle.boundingBox())!;
  const to = (await editor(page).locator(target).first().boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 40, from.y - 20, { steps: 5 });
  await page.mouse.move(to.x + 60, to.y + 2, { steps: 15 });
  await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
  await open(page);
});

test('the sample shows every block, each with its own ID, and survives a markdown round trip', async ({ page }) => {
  const json = await documentJson(page);
  expect(json.content!.map(node => node.type)).toEqual([
    'heading',
    'paragraph',
    'heading',
    'bulletList',
    'orderedList',
    'taskList',
    'blockquote',
    'horizontalRule',
    'codeBlock',
    'callout',
    'details',
    'table',
    'paragraph',
  ]);
  await expectUniqueBlockIds(page);
  await expect(page.getByTestId('roundtrip-status')).toHaveText('왕복 결과 같음');
  await expect(page.getByRole('button', { name: '실행 취소' })).toBeDisabled();
  expect(await markdown(page)).toContain('오늘 [비상금 목표](pos://goals/1) 를 점검했다.');
});

test('markdown shortcuts turn typed text into blocks and marks', async ({ page }) => {
  await clear(page);
  await page.keyboard.type('## 제목입니다');
  await page.keyboard.press('Enter');
  await page.keyboard.type('첫 문단 **굵게** 그리고 `코드` 끝');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- 목록 하나');
  await page.keyboard.press('Enter');
  await page.keyboard.type('목록 둘');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('[ ] 할 일');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('> 인용');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('1. 번호');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('---');
  await page.keyboard.type('끝 문단');

  expect((await markdown(page)).trim()).toBe(
    [
      '## 제목입니다',
      '첫 문단 **굵게** 그리고 `코드` 끝',
      '- 목록 하나\n- 목록 둘',
      '- [ ] 할 일',
      '> 인용',
      '1. 번호',
      '---',
      '끝 문단',
      '&nbsp;',
    ].join('\n\n'),
  );
  await expectUniqueBlockIds(page);
  await expect(page.getByTestId('roundtrip-status')).toHaveText('왕복 결과 같음');
});

test('the slash menu filters by Korean text, inserts with the keyboard and closes on Escape', async ({ page }) => {
  await clear(page);
  await page.keyboard.type('/');
  const menu = page.getByRole('listbox');
  await expect(menu.getByRole('option')).toHaveCount(16);
  await expect(menu.getByRole('group', { name: '기본 블록' })).toBeVisible();

  await page.keyboard.type('제목');
  await expect.poll(() => optionNames(page)).toEqual(['제목 1', '제목 2', '제목 3']);
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('option', { name: '제목 2' })).toHaveAttribute('aria-selected', 'true');
  await expect(editor(page)).toHaveAttribute('aria-activedescendant', (await menu.getByRole('option', { name: '제목 2' }).getAttribute('id'))!);
  await page.keyboard.press('Enter');
  await expect(menu).toBeHidden();
  await expect(editor(page)).not.toHaveAttribute('aria-activedescendant');
  await page.keyboard.type('슬래시로 만든 제목');
  await expect(editor(page).locator('h2')).toHaveText('슬래시로 만든 제목');

  await page.keyboard.press('Enter');
  await page.keyboard.type('/콜아웃');
  await page.keyboard.press('Enter');
  await page.keyboard.type('콜아웃 내용');
  await expect(editor(page).locator('.callout')).toHaveText('콜아웃 내용');

  await page.keyboard.press(`${MOD}+End`);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/없는블록');
  await expect(menu).toContainText('일치하는 블록이 없습니다');
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  expect(await markdown(page)).toContain('## 슬래시로 만든 제목\n\n> [!NOTE]\n> 콜아웃 내용');
});

test('a table and a toggle inserted from the slash menu round-trip', async ({ page }) => {
  await clear(page);
  await page.keyboard.type('/표');
  await expect(page.getByRole('option', { name: '표', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(editor(page).locator('th')).toHaveCount(3);
  await expect(editor(page).locator('td')).toHaveCount(6);
  await page.keyboard.type('머리');
  await page.keyboard.press('Tab');
  await page.keyboard.type('둘째');

  await page.keyboard.press(`${MOD}+End`);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.type('/토글');
  await page.keyboard.press('Enter');
  await page.keyboard.type('토글 제목');
  await expect(editor(page).locator('[data-type="details"] summary')).toHaveText('토글 제목');

  const text = await markdown(page);
  expect(text).toMatch(/\| 머리\s+\| 둘째\s+\|\s+\|/);
  expect(text).toContain('<details>\n<summary>토글 제목</summary>');
  await expect(page.getByTestId('roundtrip-status')).toHaveText('왕복 결과 같음');
});

test('composed Korean input lands once in a heading, a list item, a table cell and the slash query', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'IME composition is simulated through the Chromium DevTools protocol');
  await clear(page);
  await page.keyboard.type('# ');
  await compose(page, ['ㅎ', '하', '한']);
  await compose(page, ['ㄱ', '그', '글']);
  await expect(editor(page).locator('h1')).toHaveText('한글');

  await page.keyboard.press('Enter');
  await page.keyboard.type('- ');
  await compose(page, ['ㅇ', '이', '입']);
  await compose(page, ['ㄹ', '려', '력']);
  await page.keyboard.press('Enter');
  await compose(page, ['ㄷ', '다']);
  await compose(page, ['ㅇ', '으', '음']);
  await expect(editor(page).locator('li')).toHaveText(['입력', '다음']);

  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/');
  await compose(page, ['ㅍ', '표']);
  await expect(page.getByRole('option', { name: '표', exact: true })).toBeVisible();
  await page.keyboard.press('Enter');
  await compose(page, ['ㅅ', '세', '셀']);
  await expect(editor(page).locator('th').first()).toHaveText('셀');

  expect(await markdown(page)).toContain('# 한글\n\n- 입력\n- 다음');
  await expect(page.getByTestId('roundtrip-status')).toHaveText('왕복 결과 같음');
});

test('splitting a block gives the new block a new ID, and undo and redo restore the same IDs', async ({ page }) => {
  const before = await topBlocks(page);
  await editor(page).locator('h1').click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('새 블록');
  const after = await topBlocks(page);
  expect(after).toHaveLength(before.length + 1);
  expect(after[0]).toBe(before[0]);
  expect(before).not.toContain(after[1]);
  expect(after.slice(2)).toEqual(before.slice(1));

  await expect(async () => {
    await editor(page).focus();
    await page.keyboard.press(`${MOD}+z`);
    expect(await topBlocks(page)).toEqual(before);
  }).toPass({ intervals: [100], timeout: 10_000 });
  await expect(async () => {
    await editor(page).focus();
    await page.keyboard.press(`${MOD}+Shift+z`);
    expect(await topBlocks(page)).toEqual(after);
  }).toPass({ intervals: [100], timeout: 10_000 });
});

test('dragging a block by its handle moves it, keeps every ID, and one undo puts it back', async ({ page }) => {
  const before = await topBlocks(page);
  await dragBlock(page, '> blockquote', '> h1');
  const after = await topBlocks(page);
  expect(after[0]).toBe(before[6]);
  expect([...after].sort()).toEqual([...before].sort());
  await expect(editor(page).locator('> .ProseMirror-selectednode')).toHaveCount(1);

  await editor(page).focus();
  await page.keyboard.press(`${MOD}+z`);
  expect(await topBlocks(page)).toEqual(before);
});

test('a block moved by the handle keeps its ID even right after a paste', async ({ page }) => {
  await editor(page).locator('> p').last().click();
  await page.keyboard.press('End');
  await paste(page, { 'text/plain': ' 붙여넣은 글' });
  await expect(editor(page).locator('> p').last()).toContainText('붙여넣은 글');
  const before = await topBlocks(page);
  await dragBlock(page, '> blockquote', '> h1');
  const after = await topBlocks(page);
  expect(after[0]).toBe(before[6]);
  expect([...after].sort()).toEqual([...before].sort());
});

test('the handle lines up with its block and also appears from the gutter beside it', async ({ page }) => {
  const block = editor(page).locator('> blockquote');
  const handle = page.locator('.block-drag-handle');
  await block.hover();
  await expect(handle).toBeVisible();
  const blockBox = (await block.boundingBox())!;
  expect(Math.abs((await handle.boundingBox())!.y - blockBox.y)).toBeLessThanOrEqual(2);

  // Leave the editor, then come back through the gutter to the left of the same block.
  await page.mouse.move(5, 5);
  await expect(handle).toBeHidden();
  const host = (await page.locator('[data-block-drag-host]').boundingBox())!;
  await page.mouse.move(host.x + 6, blockBox.y + blockBox.height / 2);
  await expect(handle).toBeVisible();
  expect(Math.abs((await handle.boundingBox())!.y - blockBox.y)).toBeLessThanOrEqual(2);
});

test('clicking the handle selects the block', async ({ page }) => {
  await editor(page).locator('> pre').hover();
  await page.locator('.block-drag-handle').click();
  await expect(editor(page).locator('> pre.ProseMirror-selectednode')).toHaveCount(1);
});

test('pasted markdown text stays literal and still round-trips', async ({ page }) => {
  await clear(page);
  await paste(page, { 'text/plain': '# 제목 아님\n\n- 목록 아님' });
  const json = await documentJson(page);
  expect(json.content!.map(node => node.type)).toEqual(['paragraph', 'paragraph']);
  expect(await markdown(page)).toContain('\\# 제목 아님\n\n\\- 목록 아님');
  await expect(page.getByTestId('roundtrip-status')).toHaveText('왕복 결과 같음');
});

test('pasted HTML keeps its structure, runs no script, and gets unique block IDs', async ({ page }) => {
  const failures: string[] = [];
  page.on('pageerror', error => failures.push(String(error)));
  await clear(page);
  await paste(page, {
    'text/html':
      '<h2>웹 제목</h2><p>문단 <strong>굵게</strong> <a href="javascript:window.__xss=3">위험 링크</a></p><ul><li>하나<ul><li>중첩</li></ul></li></ul>' +
      '<script>window.__xss=1</script><img src="https://example.invalid/x.png" onerror="window.__xss=2">',
    'text/plain': 'x',
  });
  const json = await documentJson(page);
  expect(json.content!.map(node => node.type)).toEqual(expect.arrayContaining(['heading', 'paragraph', 'bulletList']));
  // External images never become image nodes: an image block only refers to an uploaded attachment.
  expect(json.content!.map(node => node.type)).not.toContain('image');
  expect(JSON.stringify(json)).not.toContain('example.invalid');
  expect(JSON.stringify(json)).not.toContain('javascript:');
  expect(await page.evaluate(() => (window as unknown as { __xss?: number }).__xss ?? null)).toBeNull();
  await expectUniqueBlockIds(page);
  expect(failures).toEqual([]);
});

test('exporting to markdown and loading it back keeps the content and leaves unique IDs', async ({ page }) => {
  const before = await markdown(page);
  await page.getByRole('button', { name: '마크다운으로 내보냈다가 다시 불러오기' }).click();
  expect(await markdown(page)).toBe(before);
  await expectUniqueBlockIds(page);
});

test('the floating toolbar reflects and toggles marks on the selection', async ({ page }) => {
  await clear(page);
  await page.keyboard.type('서식 시험');
  const toolbar = page.getByRole('toolbar', { name: '서식' });
  await expect(toolbar).toBeHidden();
  await page.keyboard.press(`${MOD}+a`);
  await expect(toolbar).toBeVisible();
  const bold = toolbar.getByRole('button', { name: '굵게' });
  await expect(bold).toHaveAttribute('aria-pressed', 'false');
  await bold.click();
  await expect(bold).toHaveAttribute('aria-pressed', 'true');
  await toolbar.getByRole('button', { name: '하이라이트' }).click();
  expect((await markdown(page)).trim()).toBe('**==서식 시험==**');
  await page.getByRole('button', { name: '실행 취소' }).click();
  await page.getByRole('button', { name: '실행 취소' }).click();
  expect((await markdown(page)).trim()).toBe('서식 시험');
});

test('the page does not scroll sideways on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(editor(page)).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});

test('the slash menu finds blocks by English aliases and a short form, and the "+" button opens it below a block', async ({ page }) => {
  await clear(page);
  await page.keyboard.type('/h1');
  await expect.poll(() => optionNames(page)).toEqual(['제목 1']);
  await page.keyboard.press('Enter');
  await expect(editor(page).locator('h1')).toHaveAttribute('data-placeholder', '제목 1');
  await page.keyboard.type('영어로 찾은 제목');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/todo');
  await page.keyboard.press('Enter');
  await page.keyboard.type('할 일 항목');
  await expect(editor(page).locator('ul[data-type="taskList"] li > div')).toHaveText('할 일 항목');

  await editor(page).locator('> h1').hover();
  await page.getByRole('button', { name: '아래에 블록 추가' }).click();
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.keyboard.type('quote');
  await page.keyboard.press('Enter');
  await page.keyboard.type('더하기로 만든 인용');
  expect(await markdown(page)).toContain('# 영어로 찾은 제목\n\n> 더하기로 만든 인용\n\n- [ ] 할 일 항목');
  await expectUniqueBlockIds(page);
});

test('the block menu duplicates, turns into another kind and deletes, and every block keeps a unique ID', async ({ page }) => {
  const before = await topBlocks(page);
  await editor(page).locator('> blockquote').hover();
  await page.locator('.block-drag-handle').click();
  const menu = page.getByRole('menu', { name: '블록 메뉴' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '삭제' })).toBeFocused();
  await menu.getByRole('menuitem', { name: '복제' }).click();
  await expect(menu).toBeHidden();
  await expect(editor(page).locator('> blockquote')).toHaveCount(2);
  await expectUniqueBlockIds(page);

  // Turn the copy (the second quote) into a heading, then delete it: the page is back to where it started.
  await editor(page).locator('> blockquote').nth(1).hover();
  await page.locator('.block-drag-handle').click();
  await page.getByRole('menuitem', { name: '제목 2' }).click();
  await expect(editor(page).locator('> blockquote')).toHaveCount(1);
  await expect(editor(page).locator('> h2').nth(1)).toHaveText('인용문입니다.');

  await editor(page).locator('> h2').nth(1).hover();
  await page.locator('.block-drag-handle').click();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitem', { name: '복제' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeHidden();
  await editor(page).locator('> h2').nth(1).hover();
  await page.locator('.block-drag-handle').click();
  await page.getByRole('menuitem', { name: '삭제' }).click();
  expect(await topBlocks(page)).toEqual(before);
});

test('Mod-Shift-Arrow moves the current block and Mod-D duplicates it', async ({ page }) => {
  const before = await topBlocks(page);
  await editor(page).locator('> blockquote').click();
  await page.keyboard.press(`${MOD}+Shift+ArrowUp`);
  let after = await topBlocks(page);
  expect(after[5]).toBe(before[6]);
  expect(after[6]).toBe(before[5]);
  await editor(page).focus();
  await page.keyboard.press(`${MOD}+Shift+ArrowDown`);
  await page.keyboard.press(`${MOD}+Shift+ArrowDown`);
  after = await topBlocks(page);
  expect(after[7]).toBe(before[6]);
  // Reading the JSON panel moved focus to its button; the cursor comes back to where it was in the quote.
  await editor(page).focus();
  await page.keyboard.type(' 그대로');
  await expect(editor(page).locator('> blockquote')).toHaveText('인용문입니다. 그대로');

  await editor(page).focus();
  await page.keyboard.press(`${MOD}+d`);
  await expect(editor(page).locator('> blockquote')).toHaveCount(2);
  await expectUniqueBlockIds(page);
});

test('the link box accepts http, https and mailto only, and Mod-K opens it', async ({ page }) => {
  await clear(page);
  await page.keyboard.type('링크 글자');
  await page.keyboard.press(`${MOD}+a`);
  await page.keyboard.press(`${MOD}+k`);
  const box = page.getByRole('textbox', { name: '링크 주소' });
  await expect(box).toBeFocused();
  await box.fill('javascript:alert(1)');
  await box.press('Enter');
  await expect(page.locator('#note-link-error')).toHaveText('http, https, mailto 주소만 넣을 수 있습니다.');
  await expect(box).toHaveAttribute('aria-invalid', 'true');
  await box.fill('example.com/a');
  await box.press('Enter');
  await expect(box).toBeHidden();
  expect((await markdown(page)).trim()).toBe('[링크 글자](https://example.com/a)');

  await editor(page).locator('a').click();
  await page.keyboard.press(`${MOD}+k`);
  await expect(box).toHaveValue('https://example.com/a');
  await box.fill('');
  await box.press('Enter');
  expect((await markdown(page)).trim()).toBe('링크 글자');
});

test('typing @ or [[ picks a page, inserts a mention chip, and the chip opens the page and follows live titles', async ({ page }) => {
  await clear(page);
  await page.keyboard.type('참고 @독서');
  await expect.poll(() => optionNames(page)).toEqual(['독서 노트']);
  await page.keyboard.press('Enter');
  await page.keyboard.type('그리고 [[주간');
  await expect.poll(() => optionNames(page)).toEqual(['주간 회고']);
  await page.keyboard.press('Enter');
  await page.keyboard.type('[[없는 페이지');
  await expect(page.getByRole('listbox')).toContainText("'없는 페이지'와 일치하는 페이지가 없습니다");
  await page.keyboard.press('Escape');

  // The unmatched '[[' stays as typed text (escaped in markdown so it is not read back as syntax).
  expect(await markdown(page)).toContain('참고 [독서 노트](pos://pages/2) 그리고 [주간 회고](pos://pages/1) \\[\\[없는 페이지');
  const chip = editor(page).locator('.record-mention[data-id="2"]');
  await expect(chip).toHaveText('📚독서 노트');
  await chip.click();
  await expect(page.getByTestId('opened-mention')).toHaveText('열린 멘션: pages/2');

  await page.getByRole('button', { name: '페이지 제목 바꾸기' }).click();
  await expect(chip).toHaveText('📚독서 노트 (새 제목)');
  // The live title is shown, not stored: the document keeps the label from when it was linked.
  expect(await markdown(page)).toContain('[독서 노트](pos://pages/2)');
});

test('the slash menu creates a subpage and links it', async ({ page }) => {
  await clear(page);
  await page.keyboard.type('/하위');
  await page.keyboard.press('Enter');
  await expect(editor(page).locator('.record-mention')).toHaveText('새 하위 페이지');
  expect(await markdown(page)).toMatch(/\[새 하위 페이지\]\(pos:\/\/pages\/\d+\)/);
});

test('a pasted image file is uploaded and stored as an attachment ID; a failed upload inserts nothing', async ({ page }) => {
  await clear(page);
  await page.keyboard.type('사진 위');
  await pasteFile(page, 'shot.png', 'image/png');
  await expect(page.getByRole('status').filter({ hasText: '이미지를 올리는 중' })).toBeVisible();
  const image = editor(page).locator('img[data-attachment-id]');
  await expect(image).toHaveAttribute('src', /^\/api\/pages\/attachments\/\d+\/content$/);
  const json = await documentJson(page);
  const node = json.content!.find(child => child.type === 'image')!;
  expect(Object.keys(node.attrs!).sort()).toEqual(['alt', 'attachmentId', 'id', 'title']);
  expect(await markdown(page)).toMatch(/사진 위\n\n!\[\]\(\/api\/pages\/attachments\/\d+\/content\)/);

  await page.getByRole('button', { name: '업로드 실패 흉내' }).click();
  await editor(page).locator('> p').first().click();
  await pasteFile(page, 'broken.png', 'image/png');
  await expect(page.getByText(/이미지를 올리지 못했습니다/)).toBeVisible();
  await expect(editor(page).locator('img')).toHaveCount(1);
  await expect(page.locator('.note-pending')).toHaveCount(0);
});

test('placeholders: the empty page, the focused empty line and empty headings', async ({ page }) => {
  await clear(page);
  await expect(editor(page).locator('> p.is-editor-empty')).toHaveCount(1);
  await page.keyboard.type('첫 줄');
  await page.keyboard.press('Enter');
  await expect(editor(page).locator('> p.is-empty')).toHaveAttribute('data-placeholder', "'/'를 입력해 명령어 사용");
  await page.keyboard.type('## ');
  await page.keyboard.press('ArrowUp');
  // The heading keeps its placeholder after the cursor leaves; the paragraph hint follows the cursor.
  await expect(editor(page).locator('> h2')).toHaveAttribute('data-placeholder', '제목 2');
});

test('read-only mode shows no editing controls but mentions still open', async ({ page }) => {
  await page.getByRole('button', { name: '읽기 전용' }).click();
  await expect(editor(page)).toHaveAttribute('contenteditable', 'false');
  await editor(page).locator('> blockquote').hover();
  await expect(page.locator('.block-drag-handle')).toBeHidden();
  await editor(page).locator('.record-mention[data-id="1"]').click();
  await expect(page.getByTestId('opened-mention')).toHaveText('열린 멘션: goals/1');
});
