/**
 * 识屏引导卡。
 *
 * 只负责「告诉用户缺什么」，不含任何安装逻辑：灵动岛不内置视觉能力，
 * 识屏依赖外部插件 dsh-vision-router。装不装是用户自己的事。
 */
(function initVisionGuard(global) {
  const INSTALL_CMD = 'dsh plugin add dsh-vision-router';

  /** 防止同一次识屏狂点造成卡片堆叠。 */
  let lastAt = 0;

  /**
   * 复制到剪贴板。渲染层没有 Node，退回旧式 execCommand。
   * @param {string} text
   */
  function copyText(text) {
    try {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.position = 'fixed';
      area.style.opacity = '0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      document.body.removeChild(area);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * @param {string} className
   * @param {string} [text]
   */
  function el(className, text) {
    const node = document.createElement('div');
    node.className = className;
    if (text) node.textContent = text;
    return node;
  }

  /**
   * @param {string} label
   * @param {'primary'|'ghost'} kind
   * @param {() => void} onClick
   */
  function button(label, kind, onClick) {
    const node = document.createElement('button');
    node.type = 'button';
    node.className = `vision-guard-btn ${kind}`;
    node.textContent = label;
    node.addEventListener('click', (event) => {
      event.stopPropagation();
      onClick();
    });
    return node;
  }

  /** @param {HTMLElement} node */
  function removeSelf(node) {
    node.closest('.vision-guard')?.remove();
  }

  /** @returns {HTMLElement} */
  function buildCard() {
    const card = el('vision-guard');

    const head = el('vision-guard-head');
    head.appendChild(el('vision-guard-dot'));
    head.appendChild(el('vision-guard-title', '识屏需要视觉插件'));
    card.appendChild(head);

    const body = el('vision-guard-body');
    body.innerHTML =
      'DeepSeek 只处理文字，看屏幕需要 <em>dsh-vision-router</em> 提供看图能力。<br />' +
      '装好后重启 DSH，回到这里再点一次「屏幕识别」。';
    card.appendChild(body);

    const cmd = el('vision-guard-cmd');
    const codeEl = document.createElement('code');
    codeEl.textContent = INSTALL_CMD;
    cmd.appendChild(codeEl);
    cmd.appendChild(
      button('复制命令', 'primary', (event) => {
        const target = event.target;
        const ok = copyText(INSTALL_CMD);
        if (target instanceof HTMLElement) {
          target.textContent = ok ? '已复制' : '请手动复制';
          setTimeout(() => {
            target.textContent = '复制命令';
          }, 1600);
        }
      }),
    );
    card.appendChild(cmd);

    const actions = el('vision-guard-actions');
    actions.appendChild(button('知道了', 'ghost', (event) => removeSelf(event.target)));
    card.appendChild(actions);
    return card;
  }

  /** 把卡片插到对话流末尾。识屏失败时调用。 */
  function show() {
    const now = Date.now();
    if (now - lastAt < 800) return;
    lastAt = now;

    const feed = document.getElementById('chat-feed');
    if (!feed) return;

    // 已有一张就不重复插入。
    if (feed.querySelector('.vision-guard')) return;

    feed.appendChild(buildCard());
    feed.scrollTop = feed.scrollHeight;

    // 卡片住在对话流里，而对话流只在 hasConversation 为真时才可见。
    // 探测失败这条路径没有经过 chat-feed 的事件处理，这里必须自己保证可见性，
    // 否则卡片会被插进一个 0×0 的隐藏容器。
    window.__islandEnsureConversationVisible?.();
  }

  global.islandVisionGuard = { show };
})(window);
