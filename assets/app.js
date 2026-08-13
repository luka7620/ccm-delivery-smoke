(function (root) {
  'use strict';

  const stages = Object.freeze(['计划', '实现', '测试', '审查', '交付']);
  const typingText = '一个可观察、可验证、可重复的交付过程。';

  function progressForStage(index, total = stages.length) {
    if (total <= 0 || index < 0) return 0;
    return Math.min(100, Math.round(((index + 1) / total) * 100));
  }

  function counterValue(progress, target) {
    const bounded = Math.max(0, Math.min(1, progress));
    const eased = 1 - Math.pow(1 - bounded, 3);
    return Math.round(eased * target);
  }

  function safeThemeRead(getStorage) {
    try {
      return getStorage().getItem('ccm-theme');
    } catch (_) {
      return null;
    }
  }

  function safeThemeWrite(getStorage, theme) {
    try {
      getStorage().setItem('ccm-theme', theme);
      return true;
    } catch (_) {
      return false;
    }
  }

  root.CCMDemo = Object.freeze({ stages, typingText, progressForStage, counterValue, safeThemeRead, safeThemeWrite });

  if (typeof document === 'undefined') return;

  const doc = document;
  const html = doc.documentElement;
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const themeToggle = doc.getElementById('theme-toggle');
  const savedTheme = safeThemeRead(() => window.localStorage);
  const preferredTheme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

  function setTheme(theme) {
    html.dataset.theme = theme;
    const isDark = theme === 'dark';
    themeToggle.setAttribute('aria-pressed', String(isDark));
    themeToggle.setAttribute('aria-label', isDark ? '切换浅色主题' : '切换深色主题');
  }

  setTheme(savedTheme || preferredTheme);
  themeToggle.addEventListener('click', () => {
    const next = html.dataset.theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    safeThemeWrite(() => window.localStorage, next);
  });
  doc.querySelector('[data-theme-demo]').addEventListener('click', () => themeToggle.click());

  const typing = doc.getElementById('typing');
  if (reduceMotion) {
    typing.textContent = typingText;
  } else {
    let charIndex = 0;
    const typeNext = () => {
      typing.textContent = typingText.slice(0, ++charIndex);
      if (charIndex < typingText.length) window.setTimeout(typeNext, 62);
    };
    window.setTimeout(typeNext, 450);
  }

  doc.querySelectorAll('a[href^="#"], [data-scroll-target]').forEach((control) => {
    control.addEventListener('click', (event) => {
      const selector = control.dataset.scrollTarget || control.getAttribute('href');
      const target = doc.querySelector(selector);
      if (!target) return;
      event.preventDefault();
      target.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
      if (target.hasAttribute('tabindex')) target.focus({ preventScroll: true });
    });
  });

  function startCounter(element) {
    if (element.dataset.started) return;
    element.dataset.started = 'true';
    const target = Number(element.dataset.counter);
    const suffix = element.dataset.suffix || '';
    if (reduceMotion) {
      element.textContent = `${target}${suffix}`;
      return;
    }
    const start = performance.now();
    const tick = (now) => {
      const progress = (now - start) / 1100;
      element.textContent = `${counterValue(progress, target)}${suffix}`;
      if (progress < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  const observed = doc.querySelectorAll('.reveal, [data-counter]');
  if ('IntersectionObserver' in window && !reduceMotion) {
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        if (entry.target.classList.contains('reveal')) entry.target.classList.add('reveal-visible');
        if (entry.target.matches('[data-counter]')) startCounter(entry.target);
        observer.unobserve(entry.target);
      });
    }, { threshold: 0.16 });
    observed.forEach((element) => observer.observe(element));
  } else {
    doc.querySelectorAll('.reveal').forEach((element) => element.classList.add('reveal-visible'));
    doc.querySelectorAll('[data-counter]').forEach(startCounter);
  }

  const runButton = doc.getElementById('run-demo');
  const resetButton = doc.getElementById('reset-demo');
  const progress = doc.getElementById('demo-progress');
  const log = doc.getElementById('demo-log');
  const status = doc.getElementById('demo-status');
  const stageElements = [...doc.querySelectorAll('[data-stage]')];
  let demoTimer = null;
  let demoRun = 0;

  function resetDemo() {
    demoRun += 1;
    window.clearTimeout(demoTimer);
    progress.style.width = '0%';
    progress.parentElement.setAttribute('aria-valuenow', '0');
    log.innerHTML = '<p class="console-placeholder">$ 点击“运行演示”，查看完整交付过程<span class="terminal-caret"></span></p>';
    status.textContent = '等待启动';
    stageElements.forEach((element) => element.classList.remove('running', 'complete'));
    runButton.disabled = false;
    runButton.innerHTML = '<span aria-hidden="true">▶</span> 运行演示';
  }

  function appendLog(stage, index) {
    if (index === 0) log.innerHTML = '';
    const now = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const line = doc.createElement('p');
    line.innerHTML = `<time>[${now}]</time> <span>✔</span> ${stage} <b>完成</b>`;
    log.appendChild(line);
    log.scrollTop = log.scrollHeight;
  }

  function runDemo() {
    const currentRun = ++demoRun;
    window.clearTimeout(demoTimer);
    progress.style.width = '0%';
    progress.parentElement.setAttribute('aria-valuenow', '0');
    stageElements.forEach((element) => element.classList.remove('running', 'complete'));
    runButton.disabled = true;
    runButton.textContent = '运行中…';
    status.textContent = '流程运行中';
    log.innerHTML = '<p><time>[SYSTEM]</time> <span>›</span> Delivery Loop 已启动</p>';
    let index = 0;

    const advance = () => {
      if (currentRun !== demoRun) return;
      stageElements.forEach((element, stageIndex) => {
        element.classList.toggle('running', stageIndex === index);
      });
      demoTimer = window.setTimeout(() => {
        if (currentRun !== demoRun) return;
        stageElements[index].classList.remove('running');
        stageElements[index].classList.add('complete');
        progress.style.width = `${progressForStage(index)}%`;
        progress.parentElement.setAttribute('aria-valuenow', String(progressForStage(index)));
        appendLog(stages[index], index);
        index += 1;
        if (index < stages.length) {
          advance();
        } else {
          status.textContent = '交付完成';
          runButton.disabled = false;
          runButton.innerHTML = '<span aria-hidden="true">↻</span> 再次运行';
        }
      }, reduceMotion ? 80 : 680);
    };
    advance();
  }

  progress.parentElement.setAttribute('role', 'progressbar');
  progress.parentElement.setAttribute('aria-label', '演示完成进度');
  progress.parentElement.setAttribute('aria-valuemin', '0');
  progress.parentElement.setAttribute('aria-valuemax', '100');
  progress.parentElement.setAttribute('aria-valuenow', '0');
  runButton.addEventListener('click', runDemo);
  resetButton.addEventListener('click', resetDemo);

  doc.querySelectorAll('.copy-button').forEach((button) => {
    button.addEventListener('click', async () => {
      const original = button.textContent;
      try {
        if (navigator.clipboard && window.isSecureContext) {
          await navigator.clipboard.writeText(button.dataset.copy);
        } else {
          const area = doc.createElement('textarea');
          area.value = button.dataset.copy;
          area.style.position = 'fixed';
          area.style.opacity = '0';
          doc.body.appendChild(area);
          area.select();
          doc.execCommand('copy');
          area.remove();
        }
        button.textContent = '已复制 ✓';
      } catch (_) {
        button.textContent = '请手动复制';
      }
      window.setTimeout(() => { button.textContent = original; }, 1600);
    });
  });

  const backToTop = doc.getElementById('back-to-top');
  const updateBackToTop = () => backToTop.classList.toggle('visible', window.scrollY > doc.getElementById('hero').offsetHeight * 0.6);
  window.addEventListener('scroll', updateBackToTop, { passive: true });
  backToTop.addEventListener('click', () => doc.getElementById('top').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' }));
  updateBackToTop();
}(typeof window !== 'undefined' ? window : globalThis));
