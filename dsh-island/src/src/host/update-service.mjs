/**
 * @layer 外部集成与 OTA 更新接口层（平台无关）
 * @porting 基于通用 JSON Manifest 协议（兼容 GitHub Releases 与自建静态清单 `latest.json`）提供版本比对、
 *          更新源持久化配置、更新检查与 SHA-256 下载暂存校验；对外通过 `http-bridge.mjs` 的 `/update*`
 *          路由与 `sidecar-host.mjs` 托盘消息触发。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { APP_VERSION, UPDATES_DIR, normalizeUpdateChannel } from '../shared/constants.mjs';

function parseSemver(input) {
  const raw = String(input || '').trim().replace(/^v/i, '');
  const withoutBuild = raw.split('+')[0];
  const dashIdx = withoutBuild.indexOf('-');
  const corePart = dashIdx >= 0 ? withoutBuild.slice(0, dashIdx) : withoutBuild;
  const prePart = dashIdx >= 0 ? withoutBuild.slice(dashIdx + 1) : '';
  const coreNums = corePart.split('.').map((seg) => {
    const n = Number.parseInt(seg, 10);
    return Number.isFinite(n) && n >= 0 ? n : 0;
  });
  while (coreNums.length < 3) coreNums.push(0);
  const preIds = prePart ? prePart.split('.').filter(Boolean) : [];
  return { major: coreNums[0], minor: coreNums[1], patch: coreNums[2], preIds };
}

/**
 * 比较两个语义化版本号（支持可选 `v` 前缀与 `-prerelease` 标签）。
 * @returns {-1 | 0 | 1} `a < b` 返回 -1，`a === b` 返回 0，`a > b` 返回 1
 */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);

  for (const key of ['major', 'minor', 'patch']) {
    if (pa[key] < pb[key]) return -1;
    if (pa[key] > pb[key]) return 1;
  }

  const aPre = pa.preIds;
  const bPre = pb.preIds;
  if (aPre.length === 0 && bPre.length === 0) return 0;
  if (aPre.length === 0) return 1;
  if (bPre.length === 0) return -1;

  const len = Math.max(aPre.length, bPre.length);
  for (let i = 0; i < len; i += 1) {
    if (i >= aPre.length) return -1;
    if (i >= bPre.length) return 1;
    const x = aPre[i];
    const y = bPre[i];
    const xNum = /^\d+$/.test(x) ? Number(x) : null;
    const yNum = /^\d+$/.test(y) ? Number(y) : null;
    if (xNum !== null && yNum !== null) {
      if (xNum < yNum) return -1;
      if (xNum > yNum) return 1;
    } else if (xNum !== null) {
      return -1;
    } else if (yNum !== null) {
      return 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/**
 * 校验更新清单 / 下载地址 URL（允许空字符串，非空时仅允许 http: / https:）。
 * @param {string} raw
 */
export function validateFeedUrl(raw) {
  if (raw === undefined || raw === null) return '';
  const trimmed = String(raw).trim();
  if (!trimmed) return '';
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid update URL: ${trimmed}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported update URL protocol: ${parsed.protocol}`);
  }
  return parsed.toString();
}

function sanitizeAssetFileName(rawName, downloadUrl) {
  let candidate = String(rawName || '').trim();
  if (!candidate && downloadUrl) {
    try {
      const pathname = new URL(downloadUrl).pathname;
      candidate = path.basename(pathname);
    } catch {
      candidate = '';
    }
  }
  const base = path.basename(candidate || 'dsh-island-update.zip');
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1F]/g, '_');
  return cleaned || 'dsh-island-update.zip';
}

function extractAssetMeta(manifest) {
  const winAsset = manifest?.assets?.['win32-x64'] || manifest?.assets?.win32 || null;
  if (winAsset && typeof winAsset === 'object') {
    return {
      platform: 'win32-x64',
      fileName: winAsset.fileName || sanitizeAssetFileName('', winAsset.downloadUrl || winAsset.url),
      downloadUrl: String(winAsset.downloadUrl || winAsset.url || '').trim(),
      sha256: String(winAsset.sha256 || '').trim().toLowerCase(),
      size: Number(winAsset.size) || 0,
    };
  }
  const fallbackUrl = String(manifest?.downloadUrl || '').trim();
  if (!fallbackUrl) return null;
  return {
    platform: 'win32-x64',
    fileName: sanitizeAssetFileName(manifest?.fileName, fallbackUrl),
    downloadUrl: fallbackUrl,
    sha256: String(manifest?.sha256 || '').trim().toLowerCase(),
    size: Number(manifest?.size) || 0,
  };
}

function firstNoteLine(notes) {
  if (typeof notes !== 'string') return '';
  const line = notes
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find(Boolean);
  return line ? line.slice(0, 80) : '';
}

/**
 * 创建通用 JSON Manifest 更新服务实例。
 */
export function createUpdateService({ getPreferences, savePreferences, pushNotification }) {
  const runtimeState = {
    currentVersion: APP_VERSION,
    status: 'idle',
    lastCheckedAt: null,
    latest: null,
    error: null,
  };

  function getPrefsSnapshot() {
    const prefs = (typeof getPreferences === 'function' ? getPreferences() : {}) || {};
    return {
      feedUrl: typeof prefs.updateFeedUrl === 'string' ? prefs.updateFeedUrl.trim() : '',
      channel: normalizeUpdateChannel(prefs.updateChannel),
      autoCheck: Boolean(prefs.autoCheckUpdate),
    };
  }

  function getState() {
    const prefs = getPrefsSnapshot();
    return {
      currentVersion: runtimeState.currentVersion,
      status: runtimeState.status,
      lastCheckedAt: runtimeState.lastCheckedAt,
      latest: runtimeState.latest,
      error: runtimeState.error,
      feedUrl: prefs.feedUrl,
      channel: prefs.channel,
      autoCheck: prefs.autoCheck,
    };
  }

  function configure({ feedUrl, channel, autoCheck } = {}) {
    const patch = {};
    if (feedUrl !== undefined) {
      patch.updateFeedUrl = validateFeedUrl(feedUrl);
    }
    if (channel !== undefined) {
      patch.updateChannel = normalizeUpdateChannel(channel);
    }
    if (autoCheck !== undefined) {
      patch.autoCheckUpdate = Boolean(autoCheck);
    }
    if (typeof savePreferences === 'function' && Object.keys(patch).length > 0) {
      savePreferences(patch);
    }
    if (patch.updateFeedUrl === '') {
      runtimeState.status = 'idle';
      runtimeState.latest = null;
      runtimeState.error = null;
    }
    return getState();
  }

  async function checkForUpdates({ feedUrl, notify = false, timeoutMs = 8000 } = {}) {
    const prefs = getPrefsSnapshot();
    const rawTarget = feedUrl !== undefined ? feedUrl : prefs.feedUrl;
    const trimmedTarget = typeof rawTarget === 'string' ? rawTarget.trim() : '';

    if (!trimmedTarget) {
      runtimeState.status = 'unconfigured';
      runtimeState.lastCheckedAt = Date.now();
      runtimeState.latest = null;
      runtimeState.error = null;
      if (notify && typeof pushNotification === 'function') {
        pushNotification({
          title: '检查更新',
          message: `当前版本 v${APP_VERSION}，尚未配置更新源 URL`,
          type: 'info',
          durationMs: 2800,
        });
      }
      return getState();
    }

    let validatedUrl;
    try {
      validatedUrl = validateFeedUrl(trimmedTarget);
    } catch (err) {
      runtimeState.status = 'error';
      runtimeState.lastCheckedAt = Date.now();
      runtimeState.error = err.message;
      if (notify && typeof pushNotification === 'function') {
        pushNotification({
          title: '检查更新失败',
          message: err.message,
          type: 'warning',
          durationMs: 2800,
        });
      }
      return getState();
    }

    runtimeState.status = 'checking';
    runtimeState.error = null;

    try {
      const res = await fetch(validatedUrl, {
        signal: AbortSignal.timeout(Number(timeoutMs) || 8000),
        headers: {
          Accept: 'application/json',
          'User-Agent': `Deepseek-Island/${APP_VERSION}`,
        },
      });
      if (!res.ok) {
        throw new Error(`Manifest HTTP ${res.status}`);
      }
      const manifest = await res.json();
      const remoteVersion = typeof manifest?.version === 'string' ? manifest.version.trim() : '';
      if (!remoteVersion) {
        throw new Error('Manifest missing required "version" field');
      }

      const asset = extractAssetMeta(manifest);
      runtimeState.latest = {
        version: remoteVersion,
        channel: normalizeUpdateChannel(manifest.channel || prefs.channel),
        releaseDate: typeof manifest.releaseDate === 'string' ? manifest.releaseDate : null,
        minCompatibleVersion:
          typeof manifest.minCompatibleVersion === 'string' ? manifest.minCompatibleVersion : null,
        notes: typeof manifest.notes === 'string' ? manifest.notes : '',
        asset,
      };
      runtimeState.lastCheckedAt = Date.now();

      const cmp = compareSemver(remoteVersion, APP_VERSION);
      if (cmp > 0) {
        runtimeState.status = 'available';
        if (notify && typeof pushNotification === 'function') {
          const noteSummary = firstNoteLine(runtimeState.latest.notes);
          pushNotification({
            title: `发现新版本 v${remoteVersion}`,
            message: noteSummary || `当前 v${APP_VERSION}，可前往更新目录下载便携升级包`,
            type: 'success',
            durationMs: 2800,
          });
        }
      } else {
        runtimeState.status = 'up-to-date';
        if (notify && typeof pushNotification === 'function') {
          pushNotification({
            title: '检查更新',
            message: `当前已是最新版本 v${APP_VERSION}`,
            type: 'info',
            durationMs: 2800,
          });
        }
      }
      return getState();
    } catch (err) {
      runtimeState.status = 'error';
      runtimeState.lastCheckedAt = Date.now();
      runtimeState.error = err?.message || String(err);
      if (notify && typeof pushNotification === 'function') {
        pushNotification({
          title: '检查更新失败',
          message: runtimeState.error,
          type: 'warning',
          durationMs: 2800,
        });
      }
      return getState();
    }
  }

  async function prepareApply({
    downloadUrl,
    sha256,
    fileName,
    dryRun = true,
    timeoutMs = 30000,
  } = {}) {
    const fallbackAsset = runtimeState.latest?.asset || null;
    const rawUrl = downloadUrl !== undefined ? downloadUrl : fallbackAsset?.downloadUrl || '';
    const trimmedUrl = typeof rawUrl === 'string' ? rawUrl.trim() : '';

    if (!trimmedUrl) {
      return { ok: false, error: 'missing_download_url' };
    }

    let validatedUrl;
    try {
      validatedUrl = validateFeedUrl(trimmedUrl);
    } catch (err) {
      return { ok: false, error: 'invalid_download_url', detail: err.message };
    }

    const expectedSha256 = String(sha256 !== undefined ? sha256 : fallbackAsset?.sha256 || '')
      .trim()
      .toLowerCase();
    const safeFileName = sanitizeAssetFileName(
      fileName !== undefined ? fileName : fallbackAsset?.fileName,
      validatedUrl
    );
    const stagingPath = path.join(UPDATES_DIR, safeFileName);
    const targetVersion = runtimeState.latest?.version || null;
    const applySteps = [
      `1. 下载升级压缩包到暂存路径 ${stagingPath} 并校验 SHA-256`,
      '2. 解压至临时目录并对比 app/release-manifest.json 完整性',
      '3. 调用 POST /control {"action":"quit"} 优雅退出当前 Sidecar Host',
      '4. 覆盖目标安装目录 app\\ 核心文件后执行 installer\\install.ps1 -SkipNpmInstall -JsonOutput 并重新拉起 Host',
    ];

    if (dryRun !== false) {
      return {
        ok: true,
        dryRun: true,
        readyToInstall: false,
        currentVersion: APP_VERSION,
        targetVersion,
        downloadUrl: validatedUrl,
        expectedSha256: expectedSha256 || null,
        stagingPath,
        applySteps,
      };
    }

    fs.mkdirSync(UPDATES_DIR, { recursive: true });
    const tempPath = `${stagingPath}.downloading-${process.pid}-${Date.now()}`;

    try {
      const res = await fetch(validatedUrl, {
        signal: AbortSignal.timeout(Number(timeoutMs) || 30000),
        headers: {
          'User-Agent': `Deepseek-Island/${APP_VERSION}`,
        },
      });
      if (!res.ok || !res.body) {
        throw new Error(`Download failed with HTTP ${res.status}`);
      }

      const hash = crypto.createHash('sha256');
      let size = 0;
      const bodyStream = Readable.fromWeb(res.body);
      bodyStream.on('data', (chunk) => {
        hash.update(chunk);
        size += chunk.length;
      });

      await pipeline(bodyStream, fs.createWriteStream(tempPath));
      const actualSha256 = hash.digest('hex').toLowerCase();

      if (expectedSha256 && actualSha256 !== expectedSha256) {
        try {
          fs.unlinkSync(tempPath);
        } catch {}
        return {
          ok: false,
          dryRun: false,
          error: 'checksum_mismatch',
          expectedSha256,
          actualSha256,
        };
      }

      try {
        if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath);
      } catch {}
      fs.renameSync(tempPath, stagingPath);

      return {
        ok: true,
        dryRun: false,
        readyToInstall: true,
        currentVersion: APP_VERSION,
        targetVersion,
        stagedPath: stagingPath,
        actualSha256,
        size,
        applySteps,
      };
    } catch (err) {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {}
      return {
        ok: false,
        dryRun: false,
        error: err?.message || String(err),
      };
    }
  }

  return {
    getState,
    configure,
    checkForUpdates,
    prepareApply,
  };
}
