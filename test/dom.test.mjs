import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appSource = await readFile(path.join(root, 'assets/app.js'), 'utf8');

function makeClassList(initial = []) {
  const classes = new Set(initial);
  return {
    add: (...names) => names.forEach((name) => classes.add(name)),
    remove: (...names) => names.forEach((name) => classes.delete(name)),
    contains: (name) => classes.has(name),
    toggle(name, force) {
      const enabled = force === undefined ? !classes.has(name) : force;
      if (enabled) classes.add(name);
      else classes.delete(name);
      return enabled;
    }
  };
}

function createHarness(storageMode = 'ok') {
  const elementsById = new Map();
  const targets = new Map();
  let documentStub;

  function makeElement({ id, classes = [], attributes = {}, dataset = {} } = {}) {
    const handlers = new Map();
    const attributeMap = new Map(Object.entries(attributes));
    const element = {
      id,
      dataset: { ...dataset },
      classList: makeClassList(classes),
      style: {},
      textContent: '',
      innerHTML: '',
      scrollTop: 0,
      scrollHeight: 0,
      offsetHeight: 800,
      children: [],
      parentElement: null,
      focusCalls: [],
      scrollCalls: [],
      setAttribute(name, value) { attributeMap.set(name, String(value)); },
      getAttribute(name) { return attributeMap.get(name) ?? null; },
      hasAttribute(name) { return attributeMap.has(name); },
      addEventListener(type, handler) {
        const listeners = handlers.get(type) || [];
        listeners.push(handler);
        handlers.set(type, listeners);
      },
      dispatch(type, event = {}) {
        for (const handler of handlers.get(type) || []) handler.call(element, event);
      },
      click() { element.dispatch('click', { preventDefault() {} }); },
      appendChild(child) { child.parentElement = element; element.children.push(child); return child; },
      remove() {},
      select() {},
      matches(selector) {
        return selector === '[data-counter]' && Object.hasOwn(element.dataset, 'counter');
      },
      focus(options) { element.focusCalls.push(options); documentStub.activeElement = element; },
      scrollIntoView(options) { element.scrollCalls.push(options); }
    };
    if (id) elementsById.set(id, element);
    return element;
  }

  const html = makeElement();
  const themeToggle = makeElement({ id: 'theme-toggle' });
  const typing = makeElement({ id: 'typing' });
  const runButton = makeElement({ id: 'run-demo' });
  const resetButton = makeElement({ id: 'reset-demo' });
  const progressParent = makeElement();
  const progress = makeElement({ id: 'demo-progress' });
  progress.parentElement = progressParent;
  const log = makeElement({ id: 'demo-log' });
  const status = makeElement({ id: 'demo-status' });
  const backToTop = makeElement({ id: 'back-to-top' });
  const hero = makeElement({ id: 'hero' });
  const top = makeElement({ id: 'top' });
  const main = makeElement({ id: 'main', attributes: { tabindex: '-1' } });
  const usage = makeElement({ id: 'usage' });
  const themeDemo = makeElement({ dataset: { themeDemo: '' } });
  const reveal = makeElement({ classes: ['reveal'] });
  const skipLink = makeElement({ classes: ['skip-link'], attributes: { href: '#main' } });
  const navLink = makeElement({ attributes: { href: '#usage' } });
  const stages = Array.from({ length: 5 }, (_, index) => makeElement({ dataset: { stage: String(index) } }));
  const body = makeElement();

  targets.set('#main', main);
  targets.set('#usage', usage);
  targets.set('#hero', hero);
  targets.set('#top', top);

  documentStub = {
    documentElement: html,
    body,
    activeElement: null,
    getElementById: (id) => elementsById.get(id) || null,
    querySelector(selector) {
      if (selector === '[data-theme-demo]') return themeDemo;
      return targets.get(selector) || null;
    },
    querySelectorAll(selector) {
      const results = {
        'a[href^="#"], [data-scroll-target]': [skipLink, navLink],
        '.reveal, [data-counter]': [reveal],
        '.reveal': [reveal],
        '[data-counter]': [],
        '[data-stage]': stages,
        '.copy-button': []
      };
      return results[selector] || [];
    },
    createElement: () => makeElement(),
    execCommand: () => true
  };

  const stored = new Map();
  const securityError = () => new DOMException('blocked', 'SecurityError');
  const storage = {
    getItem(key) {
      if (storageMode === 'getItem-throws' || storageMode === 'blocked') throw securityError();
      return stored.get(key) ?? null;
    },
    setItem(key, value) {
      if (storageMode === 'setItem-throws' || storageMode === 'blocked') throw securityError();
      stored.set(key, value);
    }
  };

  const windowStub = {
    matchMedia(query) {
      return { matches: query.includes('prefers-reduced-motion') };
    },
    addEventListener() {},
    setTimeout,
    clearTimeout,
    scrollY: 0,
    isSecureContext: false
  };
  if (storageMode === 'accessor-throws') {
    Object.defineProperty(windowStub, 'localStorage', { get() { throw securityError(); } });
  } else {
    windowStub.localStorage = storage;
  }

  return { windowStub, documentStub, reveal, themeToggle, skipLink, navLink, main, usage };
}

async function loadWithHarness(storageMode) {
  const harness = createHarness(storageMode);
  const previous = {
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  };
  Object.defineProperty(globalThis, 'window', { value: harness.windowStub, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: harness.documentStub, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true, writable: true });
  try {
    const isolatedSource = `${appSource}\n// dom-test: ${storageMode}-${Date.now()}-${Math.random()}`;
    await import(`data:text/javascript;base64,${Buffer.from(isolatedSource).toString('base64')}`);
    return { ...harness, demo: harness.windowStub.CCMDemo };
  } finally {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
}

function assertInitializedWithoutStorage(harness) {
  assert.equal(harness.documentStub.documentElement.dataset.theme, 'light');
  assert.ok(harness.reveal.classList.contains('reveal-visible'));
  assert.doesNotThrow(() => harness.themeToggle.click());
  assert.equal(harness.documentStub.documentElement.dataset.theme, 'dark');
}

test('getItem 抛错时页面继续初始化并允许切换主题', async () => {
  const harness = await loadWithHarness('getItem-throws');
  assertInitializedWithoutStorage(harness);
});

test('setItem 抛错时主题仍可在当前页面来回切换', async () => {
  const harness = await loadWithHarness('setItem-throws');
  assert.equal(harness.documentStub.documentElement.dataset.theme, 'light');
  assert.doesNotThrow(() => harness.themeToggle.click());
  assert.equal(harness.documentStub.documentElement.dataset.theme, 'dark');
  assert.doesNotThrow(() => harness.themeToggle.click());
  assert.equal(harness.documentStub.documentElement.dataset.theme, 'light');
});

test('存储读写均被阻止时页面完整初始化且主题切换有效', async () => {
  const harness = await loadWithHarness('blocked');
  assertInitializedWithoutStorage(harness);
  assert.doesNotThrow(() => harness.themeToggle.click());
  assert.equal(harness.documentStub.documentElement.dataset.theme, 'light');
});

test('localStorage 属性访问器抛错时页面继续初始化', async () => {
  const harness = await loadWithHarness('accessor-throws');
  assertInitializedWithoutStorage(harness);
});

test('跳过链接将焦点移至主内容，普通分区链接不抢焦点', async () => {
  const harness = await loadWithHarness('ok');
  let prevented = false;
  harness.skipLink.dispatch('click', { preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(harness.main.focusCalls.length, 1);
  assert.equal(harness.documentStub.activeElement, harness.main);
  harness.navLink.dispatch('click', { preventDefault() {} });
  assert.equal(harness.usage.focusCalls.length, 0);
});

test('安全主题助手覆盖成功、存储方法抛错和属性访问抛错', async () => {
  const { demo } = await loadWithHarness('ok');
  const memory = new Map([['ccm-theme', 'dark']]);
  const workingStorage = {
    getItem: (key) => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, value)
  };
  assert.equal(demo.safeThemeRead(() => workingStorage), 'dark');
  assert.equal(demo.safeThemeRead(() => { throw new DOMException('blocked', 'SecurityError'); }), null);
  assert.equal(demo.safeThemeRead(() => ({ getItem() { throw new DOMException('blocked', 'SecurityError'); } })), null);
  assert.equal(demo.safeThemeWrite(() => workingStorage, 'light'), true);
  assert.equal(memory.get('ccm-theme'), 'light');
  assert.equal(demo.safeThemeWrite(() => { throw new DOMException('blocked', 'SecurityError'); }, 'dark'), false);
  assert.equal(demo.safeThemeWrite(() => ({ setItem() { throw new DOMException('blocked', 'SecurityError'); } }), 'dark'), false);
});
