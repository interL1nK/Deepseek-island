/**
 * 安全轻量 Markdown 渲染器（不引入第三方解析器，先 HTML 转义再恢复代码块/行内代码/加粗/无序列表）。
 */
window.DeepseekMarkdown = (() => {
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderMarkdown(rawText, streaming = false) {
    const safe = escapeHtml(rawText || '');
    const codeBlocks = [];
    const withPlaceholders = safe.replace(/```[\w-]*\n?([\s\S]*?)```/g, (_m, code) => {
      const idx = codeBlocks.length;
      codeBlocks.push(`<pre><code>${code.trimEnd()}</code></pre>`);
      return `\u0000CODE${idx}\u0000`;
    });

    const blocks = withPlaceholders.split(/\n{2,}/).map((block) => {
      const trimmed = block.trim();
      if (!trimmed) return '';
      if (/^\u0000CODE\d+\u0000$/.test(trimmed)) return trimmed;

      const html = trimmed
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');

      const lines = html.split('\n');
      if (lines.every((l) => /^&gt;\s?/.test(l))) {
        const quote = lines.map((l) => l.replace(/^&gt;\s?/, '')).join('<br/>');
        return `<blockquote>${quote}</blockquote>`;
      }
      if (lines.every((l) => /^[-*•]\s+/.test(l))) {
        const items = lines.map((l) => `<li>${l.replace(/^[-*•]\s+/, '')}</li>`).join('');
        return `<ul>${items}</ul>`;
      }
      return `<p>${lines.join('<br/>')}</p>`;
    });

    let out = blocks.filter(Boolean).join('');
    codeBlocks.forEach((snippet, i) => {
      out = out.replace(`\u0000CODE${i}\u0000`, snippet);
    });

    if (streaming) {
      out += '<span class="stream-cursor"></span>';
    }
    return out;
  }

  return { escapeHtml, renderMarkdown };
})();
