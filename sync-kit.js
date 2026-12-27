/* 共用跨裝置雲端同步模組（Google Apps Script + localStorage） */
(function () {
  if (window.TeachingSync) return;

  const CFG_KEY = 'teaching_cloud_sync_cfg_v1';
  const TS_MAP_KEY = 'teaching_cloud_sync_ts_v1';

  // 既有各支教材的 localStorage key 對照表（用來在目錄頁一併同步所有現有教材）
  const KNOWN_KEYS = {
    '1-0-4':  'teaching_1-0-4_v1',
    '1-5-2':  'teaching_1-5-2_v2',
    '1-6-2':  'worksheet_1_6_2_state_v1',
    '1-7-1':  'ultraman_gk_camp_state_v1',
    '2-0-3':  'sel_g3_iep_4lessons_v2',
    '2-6-3':  'wu_iep_5lessons_v1',
    '2-7-1':  'articulation_adventure_session_v2',
    '3-0-2':  'mario_comm_articul_v2_state',
    '3-2-7':  'junior_listen_syntax_aid_v1_state',
    '4-0-6':  'teaching_4-0-6_v1',
    '4-4-78': 'ym_iep_115_v1',
    '4-5-9':  'teaching_4-5-9_v2',
    '5-5-2':  'teaching_5-5-2_v2',
    'forall': 'tingji_records_v1'
  };

  function getConfig() {
    try {
      const raw = localStorage.getItem(CFG_KEY);
      if (!raw) return { url: '', token: '' };
      const obj = JSON.parse(raw);
      return { url: String(obj.url || '').trim(), token: String(obj.token || '').trim() };
    } catch (e) {
      return { url: '', token: '' };
    }
  }

  function setConfig(url, token) {
    const clean = { url: String(url || '').trim(), token: String(token || '').trim() };
    try { localStorage.setItem(CFG_KEY, JSON.stringify(clean)); } catch (e) {}
    return clean;
  }

  function clearConfig() {
    try { localStorage.removeItem(CFG_KEY); } catch (e) {}
  }

  function isConfigured() {
    const c = getConfig();
    return Boolean(c.url && c.token);
  }

  function getTsMap() {
    try {
      const raw = localStorage.getItem(TS_MAP_KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }

  function setItemTs(id, ts) {
    try {
      const m = getTsMap();
      m[id] = Number(ts || Date.now());
      localStorage.setItem(TS_MAP_KEY, JSON.stringify(m));
    } catch (e) {}
  }

  function getItemTs(id) {
    const m = getTsMap();
    return Number(m[id] || 0);
  }

  // 支援透過專屬連結 #sync=<base64> 自動設定手機／平板（設定完立即清除網址 hash）
  function checkMagicHash() {
    try {
      const h = location.hash || '';
      if (!h.startsWith('#sync=')) return false;
      const b64 = decodeURIComponent(h.slice(6));
      const jsonStr = decodeURIComponent(escape(atob(b64)));
      const parsed = JSON.parse(jsonStr);
      if (parsed && parsed.url && parsed.token) {
        setConfig(parsed.url, parsed.token);
        if (history && history.replaceState) {
          history.replaceState(null, '', location.pathname + location.search);
        } else {
          location.hash = '';
        }
        return true;
      }
    } catch (e) {
      console.warn('快速綁定連結解析失敗:', e);
    }
    return false;
  }

  function buildMagicLink() {
    const c = getConfig();
    if (!c.url || !c.token) return '';
    const b64 = btoa(unescape(encodeURIComponent(JSON.stringify(c))));
    const base = location.origin + location.pathname;
    return base + '#sync=' + encodeURIComponent(b64);
  }

  async function apiGet(params) {
    const c = getConfig();
    if (!c.url || !c.token) return { ok: false, error: '尚未設定雲端同步' };
    const qs = new URLSearchParams(Object.assign({ token: c.token }, params || {}));
    const sep = c.url.includes('?') ? '&' : '?';
    const res = await fetch(c.url + sep + qs.toString(), { method: 'GET', cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  }

  async function apiPost(payload) {
    const c = getConfig();
    if (!c.url || !c.token) return { ok: false, error: '尚未設定雲端同步' };
    const res = await fetch(c.url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(Object.assign({ token: c.token }, payload || {}))
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.json();
  }

  async function ping() {
    return await apiGet({ action: 'ping' });
  }

  function applyRemoteItem(item) {
    if (!item || !item.id) return false;
    const id = item.id;
    const remoteTs = Number(item.updatedAt || 0);
    const localTs = getItemTs(id);
    if (remoteTs <= localTs && localTs > 0) return false;

    const storageKey = item.storageKey || KNOWN_KEYS[id];
    if (storageKey && typeof item.dataJson === 'string') {
      try {
        if (item.dataJson === '' || item.dataJson === 'null') {
          localStorage.removeItem(storageKey);
        } else {
          localStorage.setItem(storageKey, item.dataJson);
        }
      } catch (e) {}
    }

    // 同步寫入統一進度摘要供 index.html 讀取
    const hasProg = item.completedLessons !== null || item.stars !== null;
    try {
      if (hasProg) {
        localStorage.setItem('teaching_progress_' + id, JSON.stringify({
          completedLessons: item.completedLessons,
          totalLessons: item.totalLessons,
          stars: item.stars,
          maxStars: item.maxStars,
          updatedAt: remoteTs
        }));
      } else if (item.dataJson === '' || item.dataJson === 'null') {
        localStorage.removeItem('teaching_progress_' + id);
      }
    } catch (e) {}

    setItemTs(id, remoteTs || Date.now());
    return true;
  }

  async function pullAll() {
    if (!isConfigured()) return { ok: false, skipped: true };
    const resp = await apiGet({ action: 'pull' });
    if (!resp || !resp.ok) return resp || { ok: false };
    let changed = 0;
    const items = resp.items || {};
    Object.keys(items).forEach(id => {
      if (applyRemoteItem(items[id])) changed++;
    });
    return { ok: true, changed, items };
  }

  async function pullOne(id) {
    if (!isConfigured()) return { ok: false, skipped: true };
    const resp = await apiGet({ action: 'pull', id });
    if (!resp || !resp.ok) return resp || { ok: false };
    const changed = resp.item ? applyRemoteItem(resp.item) : false;
    return { ok: true, changed, item: resp.item || null };
  }

  const debounceTimers = {};

  async function pushOneNow(id, storageKey, dataObjOrStr, progress, force) {
    const now = Date.now();
    setItemTs(id, now);
    // 先寫入本地統一進度摘要
    try {
      if (progress && (progress.completedLessons !== null || progress.stars !== null)) {
        localStorage.setItem('teaching_progress_' + id, JSON.stringify(Object.assign({}, progress, { updatedAt: now })));
      } else if (force && (dataObjOrStr === null || dataObjOrStr === '')) {
        localStorage.removeItem('teaching_progress_' + id);
      }
    } catch (e) {}

    if (!isConfigured()) return { ok: false, skipped: true };

    const dataJson = dataObjOrStr === null
      ? 'null'
      : (typeof dataObjOrStr === 'string' ? dataObjOrStr : JSON.stringify(dataObjOrStr));

    return await apiPost({
      item: {
        id,
        storageKey: storageKey || KNOWN_KEYS[id] || '',
        dataJson,
        progress: progress || {},
        updatedAt: now,
        force: !!force
      }
    });
  }

  function pushOneDebounced(id, storageKey, dataObjOrStr, progress, onStatus) {
    clearTimeout(debounceTimers[id]);
    if (onStatus) onStatus('pending');
    debounceTimers[id] = setTimeout(async () => {
      if (!isConfigured()) {
        if (onStatus) onStatus('local');
        return;
      }
      if (onStatus) onStatus('syncing');
      try {
        const res = await pushOneNow(id, storageKey, dataObjOrStr, progress, false);
        if (onStatus) onStatus(res && res.ok ? 'synced' : 'error');
      } catch (e) {
        if (onStatus) onStatus('offline');
      }
    }, 1200);
  }

  // 把本機既有所有教材的 localStorage 一次同步到雲端（合併不覆蓋較新的雲端資料）
  async function syncAllBidirectional(progressGetter) {
    if (!isConfigured()) return { ok: false, error: '尚未設定雲端同步' };
    // 1. 先拉雲端最新
    const pullRes = await pullAll();
    if (!pullRes.ok) return pullRes;
    const remoteItems = pullRes.items || {};

    // 2. 把本機比雲端新（或雲端還沒有）的教材推上去
    const toPush = [];
    Object.keys(KNOWN_KEYS).forEach(id => {
      const key = KNOWN_KEYS[id];
      const raw = localStorage.getItem(key);
      if (!raw) return;
      const localTs = getItemTs(id) || Date.now();
      const remoteTs = remoteItems[id] ? Number(remoteItems[id].updatedAt || 0) : 0;
      if (!remoteItems[id] || localTs > remoteTs) {
        const prog = typeof progressGetter === 'function' ? (progressGetter(id) || {}) : {};
        toPush.push({
          id,
          storageKey: key,
          dataJson: raw,
          progress: prog,
          updatedAt: localTs,
          force: false
        });
      }
    });

    if (toPush.length > 0) {
      const pushRes = await apiPost({ items: toPush });
      if (!pushRes.ok) return pushRes;
      toPush.forEach(it => setItemTs(it.id, it.updatedAt));
    }

    return { ok: true, pulled: pullRes.changed || 0, pushed: toPush.length };
  }

  const boundFromHash = checkMagicHash();

  window.TeachingSync = {
    KNOWN_KEYS,
    boundFromHash,
    getConfig,
    setConfig,
    clearConfig,
    isConfigured,
    buildMagicLink,
    ping,
    pullAll,
    pullOne,
    pushOneNow,
    pushOneDebounced,
    syncAllBidirectional
  };
})();
