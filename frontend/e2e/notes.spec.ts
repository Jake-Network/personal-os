import { expect, type Page, test } from '@playwright/test';

import { api, signIn } from './helpers';

// Notion-like notes workspace against the real backend. Synthetic content only.
test.describe.configure({ mode: 'serial' });

interface PageRow {
  id: number;
  version: number;
  title: string;
}

const rid = () => `e2e-${Math.random().toString(36).slice(2)}`;
const editor = (page: Page) => page.locator('#notes-canvas .notes-editor');
const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const savedPatch = (page: Page) =>
  page.waitForResponse(r => /\/api\/pages\/\d+$/.test(new URL(r.url()).pathname) && r.request().method() === 'PATCH' && r.ok());

test('write a page: title, blocks, autosave, reload, body search', async ({ page }) => {
  await signIn(page);
  await page.goto('/reflect/notes');
  await expect(page.getByRole('heading', { name: '모든 페이지' })).toBeVisible();
  await page.getByRole('navigation', { name: '노트' }).getByRole('button', { name: '새 페이지', exact: true }).click();
  await expect(page).toHaveURL(/\/reflect\/notes\/\d+$/);
  const url = page.url();

  const title = page.getByLabel('페이지 제목');
  await title.fill('E2E 분기 계획');
  await title.press('Enter');
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type('첫 문단에 쓴 검색표식XQ7');
  await page.keyboard.press('Enter');
  await page.keyboard.type('/제목2');
  await expect(page.getByRole('listbox').getByRole('option', { name: '제목 2' })).toBeVisible();
  await page.keyboard.press('Enter');
  const saved = savedPatch(page);
  await page.keyboard.type('슬래시로 만든 제목');
  await saved;
  await expect(page.getByRole('status').filter({ hasText: '저장됨' })).toBeVisible();

  await page.reload();
  await expect(page.getByLabel('페이지 제목')).toHaveValue('E2E 분기 계획');
  await expect(editor(page).locator('h2')).toHaveText('슬래시로 만든 제목');
  await expect(editor(page)).toContainText('첫 문단에 쓴 검색표식XQ7');
  // The tree shows the page under its saved title.
  await expect(page.getByRole('tree', { name: '페이지' }).getByRole('link', { name: 'E2E 분기 계획' })).toBeVisible();

  // Quick find searches the body and shows where it matched.
  await page.goto('/reflect/notes');
  await expect(page.getByRole('heading', { name: '모든 페이지' })).toBeVisible();
  const dialog = page.getByRole('dialog');
  // The shortcut listener attaches after hydration; retry the key press until the dialog opens.
  await expect(async () => {
    await page.keyboard.press('Control+k');
    await expect(dialog).toBeVisible({ timeout: 1000 });
  }).toPass();
  await dialog.getByRole('combobox').fill('검색표식XQ7');
  const hit = dialog.getByRole('option', { name: /E2E 분기 계획/ });
  await expect(hit).toContainText('검색표식XQ7');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(url);
});

test('opening a page does not save it', async ({ page }) => {
  await signIn(page);
  const created = await api<PageRow>(page, 'POST', '/api/pages', {
    request_id: rid(),
    title: 'E2E 열기만 한 페이지',
    content: { type: 'doc', content: [{ type: 'codeBlock', attrs: { language: 'js' }, content: [{ type: 'text', text: 'x = 1' }] }] },
  });
  const writes: string[] = [];
  page.on('request', r => {
    if (r.method() === 'PATCH') writes.push(r.url());
  });
  await page.goto(`/reflect/notes/${created.id}`);
  await expect(editor(page)).toContainText('x = 1');
  await page.waitForTimeout(1500);
  expect(writes).toEqual([]);
  expect((await api<PageRow>(page, 'GET', `/api/pages/${created.id}`)).version).toBe(1);
});

test('a save that lost the race shows a conflict instead of overwriting', async ({ page }) => {
  await signIn(page);
  const created = await api<PageRow>(page, 'POST', '/api/pages', { request_id: rid(), title: 'E2E 충돌 노트', content: doc('원래 본문') });
  await page.goto(`/reflect/notes/${created.id}`);
  await expect(editor(page)).toContainText('원래 본문');
  // Another tab saves first.
  await api(page, 'PATCH', `/api/pages/${created.id}`, { request_id: rid(), expected_version: created.version, title: '다른 탭의 제목' });
  await editor(page).locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' 이 탭의 수정');
  const alert = page.getByRole('alert').filter({ hasText: '다른 곳에서 이 페이지가 수정되었습니다' });
  await expect(alert).toBeVisible();
  const server = await api<PageRow & { content: unknown }>(page, 'GET', `/api/pages/${created.id}`);
  expect(JSON.stringify(server.content)).not.toContain('이 탭의 수정');
  await alert.getByRole('button', { name: '최신 내용 불러오기' }).click();
  await expect(page.getByLabel('페이지 제목')).toHaveValue('다른 탭의 제목');
  await expect(alert).toBeHidden();
});

test('a conflicted draft survives leaving the note inside the app', async ({ page }) => {
  await signIn(page);
  const other = await api<PageRow>(page, 'POST', '/api/pages', { request_id: rid(), title: 'E2E 잠시 다른 노트' });
  const created = await api<PageRow>(page, 'POST', '/api/pages', { request_id: rid(), title: 'E2E 이동 충돌', content: doc('원래 본문') });
  await page.goto(`/reflect/notes/${created.id}`);
  await expect(editor(page)).toContainText('원래 본문');
  await api(page, 'PATCH', `/api/pages/${created.id}`, { request_id: rid(), expected_version: created.version, title: 'E2E 이동 충돌 다른 탭' });
  await editor(page).locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(' 지키고 싶은 초안');
  const alert = page.getByRole('alert').filter({ hasText: '다른 곳에서 이 페이지가 수정되었습니다' });
  await expect(alert).toBeVisible();
  // Leave through the sidebar and come back: the draft and the conflict are still there.
  const tree = page.getByRole('tree', { name: '페이지' });
  await tree.getByRole('link', { name: 'E2E 잠시 다른 노트' }).click();
  await expect(page).toHaveURL(new RegExp(`/reflect/notes/${other.id}$`));
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/reflect/notes/${created.id}$`));
  await expect(editor(page)).toContainText('원래 본문 지키고 싶은 초안');
  await expect(alert).toBeVisible();
});

test('restore an earlier revision from the history sheet', async ({ page }) => {
  await signIn(page);
  const created = await api<PageRow>(page, 'POST', '/api/pages', { request_id: rid(), title: 'E2E 수정 기록', content: doc('첫 버전 본문') });
  await api(page, 'PATCH', `/api/pages/${created.id}`, { request_id: rid(), expected_version: 1, content: doc('두 번째 버전 본문') });
  await page.goto(`/reflect/notes/${created.id}`);
  await expect(editor(page)).toContainText('두 번째 버전 본문');
  await page.getByRole('button', { name: '페이지 메뉴', exact: true }).click();
  await page.getByRole('menuitem', { name: '수정 기록' }).click();
  const sheet = page.getByRole('dialog', { name: '수정 기록' });
  await sheet.getByRole('list', { name: '저장된 버전' }).getByRole('button').nth(1).click();
  await expect(sheet).toContainText('첫 버전 본문');
  await sheet.getByRole('button', { name: '이 버전으로 되돌리기' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: '되돌리기' }).click();
  await expect(editor(page)).toContainText('첫 버전 본문');
  await expect(editor(page)).not.toContainText('두 번째 버전 본문');
});

test('trash and restore, backlinks and export', async ({ page }) => {
  await signIn(page);
  const target = await api<PageRow>(page, 'POST', '/api/pages', { request_id: rid(), title: 'E2E 언급 대상', content: doc('대상 본문') });
  await api(page, 'POST', '/api/pages', {
    request_id: rid(),
    title: 'E2E 언급한 노트',
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: '오늘 ' }, { type: 'recordMention', attrs: { table: 'pages', id: target.id, label: 'E2E 언급 대상' } }] }],
    },
  });
  await page.goto(`/reflect/notes/${target.id}`);
  await page.getByRole('button', { name: /이 페이지를 언급한 곳 1/ }).click();
  await expect(page.getByRole('link', { name: 'E2E 언급한 노트 오늘 E2E 언급 대상' })).toBeVisible();

  const exported = await page.request.get(`/api/pages/${target.id}/export`);
  expect(exported.ok()).toBeTruthy();
  expect(await exported.text()).toBe('# E2E 언급 대상\n\n대상 본문\n');

  await page.getByRole('button', { name: '페이지 메뉴', exact: true }).click();
  await page.getByRole('menuitem', { name: '휴지통으로 이동' }).click();
  await expect(page.getByText('이 페이지는 휴지통에 있습니다.')).toBeVisible();
  await expect(page.getByLabel('페이지 제목')).toBeDisabled();
  await page.getByRole('button', { name: '복원' }).click();
  await expect(page.getByText('이 페이지는 휴지통에 있습니다.')).toBeHidden();
  // Restoring raised the version in this tab: the next edit saves instead of conflicting with it.
  await editor(page).locator('p').first().click();
  await page.keyboard.press('End');
  const saved = savedPatch(page);
  await page.keyboard.type(' 복원 뒤 수정');
  await saved;
  await expect(page.getByRole('alert').filter({ hasText: '다른 곳에서 이 페이지가 수정되었습니다' })).toBeHidden();
});

test("today's journal and a page from a template", async ({ page }) => {
  await signIn(page);
  await page.goto('/reflect/notes');
  await page.getByRole('navigation', { name: '노트' }).getByRole('button', { name: '오늘 일기' }).click();
  await expect(page).toHaveURL(/\/reflect\/notes\/\d+$/);
  await expect(page.getByLabel('종류')).toHaveValue('journal');
  const journalUrl = page.url();
  // Opening it again goes to the same page (one journal per day).
  await page.goto('/reflect/notes/journal');
  await page.getByRole('button', { name: '오늘 일기 쓰기' }).click();
  await expect(page).toHaveURL(journalUrl);

  await page.goto('/reflect/notes');
  await page.getByRole('button', { name: /회의록/ }).first().click();
  await expect(page).toHaveURL(/\/reflect\/notes\/\d+$/);
  await expect(page.getByLabel('페이지 제목')).toHaveValue('회의록');
  await expect(editor(page).locator('h2').first()).toHaveText('참석자');
});

test('drag a page into another page in the tree', async ({ page }) => {
  await signIn(page);
  const parent = await api<PageRow>(page, 'POST', '/api/pages', { request_id: rid(), title: 'E2E 부모 페이지' });
  const child = await api<PageRow>(page, 'POST', '/api/pages', { request_id: rid(), title: 'E2E 옮길 페이지' });
  await page.goto('/reflect/notes');
  const tree = page.getByRole('tree', { name: '페이지' });
  const source = tree.getByRole('link', { name: 'E2E 옮길 페이지' });
  const target = tree.getByRole('link', { name: 'E2E 부모 페이지' });
  await source.dragTo(target);
  await expect
    .poll(async () => (await api<PageRow & { parent_id: number | null }>(page, 'GET', `/api/pages/${child.id}`)).parent_id)
    .toBe(parent.id);
});

test('live record mentions, notes about a record, the review list and the task board', async ({ page }) => {
  await signIn(page);
  await page.goto('/reflect/notes');
  const suffix = Math.random().toString(36).slice(2, 7);
  const goal = await api<{ id: number }>(page, 'POST', '/api/data/goals', { title: `E2E목표${suffix}`, category: 'personal', target_value: '10', current_value: '3', unit: '권' });
  const task = await api<{ id: number }>(page, 'POST', '/api/data/tasks', { title: `E2E연결할일${suffix}` });

  // The weekly review starts with the open goals as live mentions: current title and state, not a copy.
  await page.getByRole('button', { name: /주간 회고/ }).first().click();
  await expect(page).toHaveURL(/\/reflect\/notes\/\d+$/);
  const reviewUrl = page.url();
  const goalChip = editor(page).locator(`.record-mention[data-table="goals"][data-id="${goal.id}"]`);
  await expect(goalChip).toContainText(`E2E목표${suffix}`);
  await expect(goalChip).toContainText('진행 중 · 3 / 10 권');

  // '@' offers records next to pages; the chosen task is linked as a mention.
  await editor(page).locator('h2').first().click();
  await page.keyboard.press('End');
  const saved = savedPatch(page);
  await page.keyboard.type(` @E2E연결할일${suffix}`);
  await expect(page.getByRole('listbox').getByRole('option', { name: `E2E연결할일${suffix}` })).toBeVisible();
  await page.keyboard.press('Enter');
  await saved;
  await expect(editor(page).locator(`.record-mention[data-table="tasks"][data-id="${task.id}"]`)).toContainText('할 일');

  // The goal's sheet lists the notes about it and starts a new one linked by property.
  await page.goto(`/plan/goals?record=${goal.id}`);
  const related = page.getByRole('region', { name: '관련 기록' });
  await expect(related.getByRole('link', { name: /주간 회고/ })).toBeVisible();
  await related.getByRole('button', { name: '노트 쓰기' }).click();
  await expect(page).toHaveURL(/\/reflect\/notes\/\d+$/);
  await expect(page.getByLabel('페이지 제목')).toHaveValue(`E2E목표${suffix}`);
  await expect(page.getByLabel('목표', { exact: true })).toHaveValue(String(goal.id));
  await page.goto(`/plan/tasks?record=${task.id}`);
  await expect(page.getByRole('region', { name: '관련 기록' }).getByRole('link', { name: /주간 회고/ })).toBeVisible();

  // Pages still being followed show on the review list with the linked goal's current state.
  await api(page, 'POST', '/api/pages', { request_id: rid(), title: `E2E점검${suffix}`, kind: 'project_log', status: 'active', goal_id: goal.id });
  await page.goto('/reflect/notes');
  const queue = page.locator('section').filter({ has: page.getByRole('heading', { name: /점검할 기록/ }) });
  const row = queue.getByRole('link', { name: new RegExp(`E2E점검${suffix}`) });
  await expect(row).toContainText(`목표 · E2E목표${suffix}`);
  await expect(row).toContainText('오늘 수정');

  // The task board moves a card between status columns.
  await page.goto('/plan/tasks');
  await page.getByRole('group', { name: '보기 방식' }).getByRole('button', { name: '보드' }).click();
  const card = page.getByRole('group', { name: /^할 일 \d+개$/ }).locator('div', { hasText: `E2E연결할일${suffix}` }).first();
  await card.hover();
  await card.getByRole('button', { name: `E2E연결할일${suffix} 상태 바꾸기` }).click();
  await page.getByRole('menuitem', { name: '진행 중' }).click();
  await expect(page.getByRole('group', { name: /^진행 중 \d+개$/ })).toContainText(`E2E연결할일${suffix}`);

  // A deleted record is shown as gone, not under its old title as if it still existed.
  await api(page, 'DELETE', `/api/data/goals/${goal.id}`);
  await page.goto(reviewUrl);
  await expect(goalChip).toHaveClass(/is-missing/);
  await expect(goalChip).toContainText('찾을 수 없음');

  // Leave the shared database as the later specs expect it (no extra open work on the home screen).
  await api(page, 'DELETE', `/api/data/tasks/${task.id}`);
});

test('a page shared for consultation is sent only when note search is on, and purge can remove its evidence', async ({ page }) => {
  await signIn(page);
  const marker = `E2E공유노트${Math.random().toString(36).slice(2, 7)}`;
  const created = await api<PageRow>(page, 'POST', '/api/pages', { request_id: rid(), title: 'E2E 공유 노트', content: doc(`이직 준비 메모 ${marker}`) });
  type Preview = { note_citations?: { page_id: number; text: string }[] };
  const preview = (noteSearch: boolean) =>
    api<Preview>(page, 'POST', '/api/advisor/context/preview', { message: `이직 준비 ${marker}`, note_search: noteSearch });

  // Not shared yet: even with note search on, nothing of the page is in what would be sent.
  expect(JSON.stringify(await preview(true))).not.toContain(marker);

  // Share it from the page's properties and give it a topic.
  await page.goto(`/reflect/notes/${created.id}`);
  await page.getByRole('button', { name: '속성 추가' }).click();
  let saved = savedPatch(page);
  await page.getByRole('switch', { name: '상담에 공유' }).click();
  await saved;
  await expect(page.getByTitle('노트 검색을 켠 상담 질문에서 근거로 쓸 수 있습니다')).toBeVisible();
  saved = savedPatch(page);
  await page.getByRole('group', { name: '주제' }).getByRole('button', { name: '커리어' }).click();
  await saved;

  // Once indexed, note search finds it; without note search it stays out.
  await expect(async () => {
    const shown = await preview(true);
    expect(shown.note_citations?.map(c => c.page_id)).toEqual([created.id]);
    expect(shown.note_citations?.[0].text).toContain(marker);
  }).toPass({ timeout: 30_000 });
  expect(JSON.stringify(await preview(false))).not.toContain(marker);

  // The composer offers the switch per question.
  await page.goto('/advisor');
  await page.getByRole('button', { name: '노트 검색 꺼짐' }).click();
  await page.getByRole('switch', { name: '공유한 노트에서 근거 찾기' }).click();
  await expect(page.getByRole('button', { name: '노트 검색 켜짐' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Trash, then purge with the evidence option: it is gone from note search.
  await api(page, 'POST', `/api/pages/${created.id}/trash`);
  expect(JSON.stringify(await preview(true))).not.toContain(marker);
  await page.goto(`/reflect/notes/${created.id}`);
  await page.getByRole('button', { name: '영구 삭제' }).click();
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('checkbox').click();
  const purged = page.waitForResponse(r => r.request().method() === 'DELETE' && r.url().includes(`/api/pages/${created.id}?purge_evidence=true`));
  await dialog.getByRole('button', { name: '영구 삭제' }).click();
  expect((await purged).status()).toBe(204);
  await expect(page).toHaveURL(/\/reflect\/notes$/);
});
