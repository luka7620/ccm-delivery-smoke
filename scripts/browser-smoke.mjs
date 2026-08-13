import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const htmlPath = resolve(process.argv[2] ?? 'docs/delivery-loop.html');
const pageUrl = pathToFileURL(htmlPath).href;
const intervalMs = 1600;

function attachGuards(page, label) {
  const errors = [];
  const externalRequests = [];
  page.on('pageerror', (error) => errors.push(`${label} 页面错误：${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${label} 控制台错误：${message.text()}`);
  });
  page.on('request', (request) => {
    if (/^https?:/i.test(request.url())) externalRequests.push(request.url());
  });
  return () => {
    assert.deepEqual(errors, [], `${label} 不应产生脚本或控制台错误`);
    assert.deepEqual(externalRequests, [], `${label} 不应发起外部网络请求`);
  };
}

async function waitForStatusChange(page, previous, message) {
  await page.waitForFunction(
    ({ selector, oldText }) => document.querySelector(selector)?.textContent !== oldText,
    { selector: '#stage-status', oldText: previous },
    { timeout: 5000 },
  ).catch(() => assert.fail(message));
}

async function assertOneActiveStage(page, message) {
  assert.equal(await page.locator('.stage-node.active').count(), 1, message);
}

async function assertActionButton(control, expectedName, label) {
  assert.equal(await control.getAttribute('aria-pressed'), null, `${label}不应设置 aria-pressed`);
  assert.equal(await control.innerText(), expectedName, `${label}应显示“${expectedName}”`);
  const snapshot = await control.ariaSnapshot();
  assert.match(snapshot, new RegExp(`button "${expectedName}"`), `${label}的无障碍名称应为“${expectedName}”；快照：${snapshot}`);
  assert.ok(!snapshot.includes('[pressed'), `${label}的无障碍快照不应暴露 pressed 状态；快照：${snapshot}`);
}

async function accessibilityExpanded(page, cardIndex) {
  const session = await page.context().newCDPSession(page);
  try {
    const { root } = await session.send('DOM.getDocument');
    const { nodeIds } = await session.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '.card details' });
    const { nodes } = await session.send('Accessibility.getPartialAXTree', { nodeId: nodeIds[cardIndex], fetchRelatives: true });
    const disclosure = nodes.find((node) => node.properties?.some((property) => property.name === 'expanded'));
    assert.ok(disclosure, `第 ${cardIndex + 1} 张卡片的可访问树应包含带 expanded 属性的原生 disclosure 控件；AX 节点：${JSON.stringify(nodes)}`);
    const expanded = disclosure.properties.find((property) => property.name === 'expanded');
    return { value: expanded?.value?.value, node: disclosure };
  } finally {
    await session.detach();
  }
}

async function assertDisclosure(page, card, cardIndex, expectedOpen, paragraphText, label) {
  const details = card.locator('details');
  const paragraph = details.locator('p');
  assert.equal(await details.evaluate((element) => element.open), expectedOpen, `${label} 的 details.open 状态错误`);
  assert.equal(await paragraph.isVisible(), expectedOpen, `${label} 的详情可见性必须与 open 同步`);
  const cardSnapshot = await card.ariaSnapshot();
  assert.equal(cardSnapshot.includes(paragraphText), expectedOpen, `${label} 的详情文本可访问树暴露状态错误；快照：${cardSnapshot}`);
  assert.match(cardSnapshot, /group:/, `${label} 的可访问树应包含原生 disclosure group`);
  const expandedState = await accessibilityExpanded(page, cardIndex);
  assert.equal(expandedState.value === true || expandedState.value === 'true', expectedOpen, `${label} 的原生 disclosure expanded 状态必须与 open 同步；AX 节点：${JSON.stringify(expandedState.node)}`);
}

function secondsList(value) {
  return value.split(',').map((part) => {
    const text = part.trim();
    return text.endsWith('ms') ? Number.parseFloat(text) / 1000 : Number.parseFloat(text);
  });
}

async function assertShortMotion(locator, label) {
  const values = await locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return { animation: style.animationDuration, transition: style.transitionDuration };
  });
  for (const duration of [...secondsList(values.animation), ...secondsList(values.transition)]) {
    assert.ok(Number.isFinite(duration) && duration <= 0.01, `${label} 的动态时长应不超过 0.01 秒，实际为 ${duration}`);
  }
}

async function assertAnchorClearsNav(page, linkSelector, targetId, label) {
  await page.locator(linkSelector).click();
  let previousTop;
  let stableSamples = 0;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && stableSamples < 2) {
    const currentTop = await page.locator(`#${targetId}`).evaluate((element) => element.getBoundingClientRect().top);
    const viewportHeight = page.viewportSize().height;
    stableSamples = typeof previousTop === 'number' && Math.abs(currentTop - previousTop) < 1 && currentTop < viewportHeight ? stableSamples + 1 : 0;
    previousTop = currentTop;
    await page.waitForTimeout(100);
  }
  assert.ok(stableSamples >= 2, `${label}滚动后应稳定落在视口内`);
  const positions = await page.evaluate((id) => {
    const navBottom = document.querySelector('nav').getBoundingClientRect().bottom;
    const target = document.getElementById(id);
    const heading = target.querySelector('h2');
    return { navBottom, targetTop: target.getBoundingClientRect().top, headingTop: heading?.getBoundingClientRect().top ?? target.getBoundingClientRect().top };
  }, targetId);
  assert.ok(positions.targetTop >= positions.navBottom - 1, `${label}目标区域不应被导航栏遮挡；位置：${JSON.stringify(positions)}`);
  assert.ok(positions.headingTop >= positions.navBottom - 1, `${label}首个标题不应被导航栏遮挡；位置：${JSON.stringify(positions)}`);
}

const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'no-preference' });
  const page = await context.newPage();
  const verifyMainGuards = attachGuards(page, '动态页面');
  await page.goto(pageUrl, { waitUntil: 'load' });
  verifyMainGuards();

  const outsideRevealState = await page.locator('.reveal').evaluateAll((elements) => elements
    .filter((element) => element.getBoundingClientRect().top >= innerHeight)
    .map((element) => element.classList.contains('visible')));
  assert.ok(outsideRevealState.length > 0, '初始视口外应存在 reveal 元素');
  assert.ok(outsideRevealState.every((visible) => !visible), '初始视口外的 reveal 元素不应提前 visible');

  const initialStatus = await page.locator('#stage-status').innerText();
  await waitForStatusChange(page, initialStatus, '阶段循环应在 5 秒内推进');
  await assertOneActiveStage(page, '阶段循环推进时必须恰有一个活跃节点');
  const stageStatus = page.locator('#stage-status');
  assert.equal(await stageStatus.getAttribute('aria-live'), null, '自动阶段状态不应设置 aria-live');
  assert.equal(await stageStatus.getAttribute('role'), null, '自动阶段状态不应设置 live-region 角色');
  assert.equal(await stageStatus.evaluate((element) => element.tagName), 'SPAN', '自动阶段状态不应使用 output 元素');
  const flowControlsSnapshot = await page.locator('.flow-controls').ariaSnapshot();
  assert.ok(!/\b(status|log|alert)\b|live\s*:/i.test(flowControlsSnapshot), `自动阶段状态的无障碍快照不应包含 live-region 线索；快照：${flowControlsSnapshot}`);

  const cycleControl = page.locator('#cycle-control');
  await cycleControl.click();
  await assertActionButton(cycleControl, '播放循环', '暂停后的按钮');
  const pausedStatus = await page.locator('#stage-status').innerText();
  await page.waitForTimeout(intervalMs * 2 + 250);
  assert.equal(await page.locator('#stage-status').innerText(), pausedStatus, '暂停后阶段状态必须保持不变');
  await assertOneActiveStage(page, '暂停时必须恰有一个活跃节点');
  await cycleControl.click();
  await assertActionButton(cycleControl, '暂停循环', '恢复播放后的按钮');
  await waitForStatusChange(page, pausedStatus, '恢复播放后阶段循环应在 5 秒内继续');

  await page.locator('nav a[href="#steps"]').click();
  await page.waitForFunction(() => {
    const top = document.getElementById('steps')?.getBoundingClientRect().top;
    return typeof top === 'number' && top >= -2 && top <= window.innerHeight;
  }, null, { timeout: 5000 }).catch(() => assert.fail('导航链接应滚动到“使用步骤”区域'));
  await assertAnchorClearsNav(page, 'nav a[href="#steps"]', 'steps', '桌面“使用步骤”锚点');

  const reveals = page.locator('.reveal');
  for (let index = 0; index < await reveals.count(); index += 1) {
    const reveal = reveals.nth(index);
    await reveal.scrollIntoViewIfNeeded();
    await reveal.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.waitForFunction(
      (element) => element.classList.contains('visible') && getComputedStyle(element).opacity === '1',
      await reveal.elementHandle(),
      { timeout: 5000 },
    ).catch(() => assert.fail(`第 ${index + 1} 个 reveal 元素滚动后应可见`));
  }

  const cards = page.locator('.card');
  assert.equal(await cards.count(), 5, '页面应有五张阶段卡片');
  for (let index = 0; index < 5; index += 1) {
    const card = cards.nth(index);
    await card.scrollIntoViewIfNeeded();
    const paragraphText = (await card.locator('details p').textContent()).trim();
    const label = `第 ${index + 1} 张卡片`;
    await assertDisclosure(page, card, index, false, paragraphText, `${label} 初始状态`);
    const summary = card.locator('summary');
    await summary.click();
    await assertDisclosure(page, card, index, true, paragraphText, `${label} 鼠标展开后`);
    await summary.focus();
    await summary.press('Enter');
    await assertDisclosure(page, card, index, false, paragraphText, `${label} Enter 收起后`);
    await summary.press('Space');
    await assertDisclosure(page, card, index, true, paragraphText, `${label} Space 展开后`);
  }
  verifyMainGuards();
  await context.close();

  const degradedContext = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'no-preference' });
  const degradedPage = await degradedContext.newPage();
  await degradedPage.addInitScript(() => { delete window.ResizeObserver; });
  const verifyDegradedGuards = attachGuards(degradedPage, '无 ResizeObserver 页面');
  await degradedPage.goto(pageUrl, { waitUntil: 'load' });
  assert.equal(await degradedPage.evaluate(() => typeof ResizeObserver), 'undefined', '降级测试必须真实移除 ResizeObserver');
  verifyDegradedGuards();
  const degradedOffset = await degradedPage.locator('html').evaluate((element) => element.style.getPropertyValue('--nav-offset'));
  assert.match(degradedOffset, /^\d+(?:\.\d+)?px$/, `缺少 ResizeObserver 时仍应执行一次导航偏移同步，实际为“${degradedOffset}”`);

  const degradedReveals = degradedPage.locator('.reveal');
  for (let index = 0; index < await degradedReveals.count(); index += 1) {
    const reveal = degradedReveals.nth(index);
    await reveal.scrollIntoViewIfNeeded();
    await reveal.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await degradedPage.waitForFunction(
      (element) => element.classList.contains('visible') && getComputedStyle(element).opacity === '1',
      await reveal.elementHandle(),
      { timeout: 5000 },
    ).catch(() => assert.fail(`缺少 ResizeObserver 时第 ${index + 1} 个 reveal 元素滚动后应可见`));
  }

  const degradedDetails = degradedPage.locator('.card details').first();
  const degradedSummary = degradedDetails.locator('summary');
  assert.equal(await degradedDetails.evaluate((element) => element.open), false, '缺少 ResizeObserver 时详情初始化仍应将卡片收起');
  await degradedSummary.click();
  assert.equal(await degradedDetails.evaluate((element) => element.open), true, '缺少 ResizeObserver 时详情仍应可展开');
  assert.ok(await degradedDetails.locator('p').isVisible(), '缺少 ResizeObserver 时展开的详情文本应可见');
  await degradedSummary.click();
  assert.equal(await degradedDetails.evaluate((element) => element.open), false, '缺少 ResizeObserver 时详情仍应可收起');

  const degradedStatus = degradedPage.locator('#stage-status');
  const degradedInitialStatus = await degradedStatus.innerText();
  await waitForStatusChange(degradedPage, degradedInitialStatus, '缺少 ResizeObserver 时阶段循环仍应推进');
  const degradedControl = degradedPage.locator('#cycle-control');
  await degradedControl.click();
  await assertActionButton(degradedControl, '播放循环', '缺少 ResizeObserver 时暂停后的按钮');
  const degradedPausedStatus = await degradedStatus.innerText();
  await degradedPage.waitForTimeout(intervalMs * 2 + 250);
  assert.equal(await degradedStatus.innerText(), degradedPausedStatus, '缺少 ResizeObserver 时暂停应冻结阶段状态');
  await degradedControl.click();
  await assertActionButton(degradedControl, '暂停循环', '缺少 ResizeObserver 时恢复播放后的按钮');
  await waitForStatusChange(degradedPage, degradedPausedStatus, '缺少 ResizeObserver 时阶段循环仍应恢复');
  verifyDegradedGuards();
  await degradedContext.close();

  const mobileContext = await browser.newContext({ viewport: { width: 320, height: 640 }, reducedMotion: 'no-preference' });
  const mobilePage = await mobileContext.newPage();
  const verifyMobileGuards = attachGuards(mobilePage, '窄屏页面');
  await mobilePage.goto(pageUrl, { waitUntil: 'load' });
  verifyMobileGuards();
  const mobileNavHeight = await mobilePage.locator('nav').evaluate((element) => element.getBoundingClientRect().height);
  assert.ok(mobileNavHeight > 80, `320px 窄屏导航栏应高于 80px，实际为 ${mobileNavHeight}px`);
  for (const [id, text] of [['overview', '结构总览'], ['roles', '阶段职责'], ['steps', '使用步骤'], ['results', '结果查看']]) {
    await assertAnchorClearsNav(mobilePage, `nav a[href="#${id}"]`, id, `窄屏“${text}”锚点`);
  }
  verifyMobileGuards();
  await mobileContext.close();

  const mobileReducedContext = await browser.newContext({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' });
  const mobileReducedPage = await mobileReducedContext.newPage();
  const verifyMobileReducedGuards = attachGuards(mobileReducedPage, '窄屏减少动态效果页面');
  await mobileReducedPage.goto(pageUrl, { waitUntil: 'load' });
  await assertAnchorClearsNav(mobileReducedPage, 'nav a[href="#results"]', 'results', '窄屏减少动态效果“结果查看”锚点');
  verifyMobileReducedGuards();
  await mobileReducedContext.close();

  const mobileNoJsContext = await browser.newContext({ viewport: { width: 320, height: 640 }, javaScriptEnabled: false });
  const mobileNoJsPage = await mobileNoJsContext.newPage();
  const verifyMobileNoJsGuards = attachGuards(mobileNoJsPage, '窄屏禁用 JavaScript 页面');
  await mobileNoJsPage.goto(pageUrl, { waitUntil: 'load' });
  await assertAnchorClearsNav(mobileNoJsPage, 'nav a[href="#results"]', 'results', '窄屏无 JavaScript“结果查看”锚点');
  verifyMobileNoJsGuards();
  await mobileNoJsContext.close();

  const reducedContext = await browser.newContext({ viewport: { width: 1280, height: 720 }, reducedMotion: 'reduce' });
  const reducedPage = await reducedContext.newPage();
  const verifyReducedGuards = attachGuards(reducedPage, '减少动态效果页面');
  await reducedPage.goto(pageUrl, { waitUntil: 'load' });
  verifyReducedGuards();
  const reducedControl = reducedPage.locator('#cycle-control');
  await assertActionButton(reducedControl, '播放循环', '减少动态效果下默认暂停的按钮');
  const reducedStatus = await reducedPage.locator('#stage-status').innerText();
  await reducedPage.waitForTimeout(intervalMs * 2 + 250);
  assert.equal(await reducedPage.locator('#stage-status').innerText(), reducedStatus, '减少动态效果时阶段状态必须保持不变');
  const reducedReveals = reducedPage.locator('.reveal');
  for (let index = 0; index < await reducedReveals.count(); index += 1) {
    const reveal = reducedReveals.nth(index);
    assert.ok(await reveal.evaluate((element) => element.classList.contains('visible')), `减少动态效果时第 ${index + 1} 个 reveal 应立即 visible`);
    assert.equal(await reveal.evaluate((element) => getComputedStyle(element).opacity), '1', `减少动态效果时第 ${index + 1} 个 reveal 不应隐藏`);
  }
  const reducedDetails = reducedPage.locator('.card details').first();
  await reducedDetails.locator('summary').click();
  await assertShortMotion(reducedPage.locator('.connector').first(), '流程连接线');
  await assertShortMotion(reducedPage.locator('.eyebrow'), '页头徽标');
  await assertShortMotion(reducedPage.locator('.card.reveal').first(), '阶段卡片');
  await assertShortMotion(reducedDetails.locator('p'), '详情段落');
  verifyReducedGuards();
  await reducedContext.close();

  const noJsContext = await browser.newContext({ viewport: { width: 1280, height: 720 }, javaScriptEnabled: false });
  const noJsPage = await noJsContext.newPage();
  const verifyNoJsGuards = attachGuards(noJsPage, '禁用 JavaScript 页面');
  await noJsPage.goto(pageUrl, { waitUntil: 'load' });
  verifyNoJsGuards();
  assert.ok(!(await noJsPage.locator('html').getAttribute('class'))?.split(/\s+/).includes('js'), '禁用 JavaScript 时 html 不应出现 js 类');
  const noJsDetails = noJsPage.locator('.card details');
  assert.equal(await noJsDetails.count(), 5, '禁用 JavaScript 时应保留五个 details');
  for (let index = 0; index < 5; index += 1) {
    const detail = noJsDetails.nth(index);
    assert.ok(await detail.evaluate((element) => element.open), `禁用 JavaScript 时第 ${index + 1} 个详情应展开`);
    assert.ok(await detail.locator('p').isVisible(), `禁用 JavaScript 时第 ${index + 1} 个详情文本应可见`);
  }
  for (const [selector, text] of [
    ['.hero', '自动交付闭环'], ['#overview', 'Planning'], ['#roles', '每一站都承担明确责任'],
    ['#steps', '提交需求'], ['#results', 'GitHub PR'], ['footer', '本页自包含'],
  ]) {
    const target = noJsPage.locator(selector).getByText(text, { exact: false }).first();
    assert.ok(await target.isVisible(), `禁用 JavaScript 时 ${selector} 中的“${text}”应可见`);
  }
  verifyNoJsGuards();
  await noJsContext.close();

  console.log(`OK: 动态循环、无 ResizeObserver 降级回退、窄屏锚点不被导航栏遮挡（320px 导航高 ${mobileNavHeight}px）、无 aria-pressed 的动作按钮、无 live region 的自动状态、暂停恢复、导航、逐元素显现、原生 disclosure 无障碍状态、减少动态效果、无 JS 与零外部请求全部通过`);
} finally {
  await browser.close();
}
