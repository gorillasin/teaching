/* 聽語巡迴互動教材 — 統一骨架核心（回目錄、進度與星星、zh-TW 語速三段、提示分級、統一10欄CSV、跨裝置同步） */
(function () {
  if (window.TeachingCore) return;

  const RATE_KEY = 'teaching_tts_rate_v1';
  let currentRate = parseFloat(localStorage.getItem(RATE_KEY) || '0.85');
  if (![0.7, 0.85, 1.0].includes(currentRate)) currentRate = 0.85;

  let currentPromptLevel = '獨立完成';
  let itemStartTime = Date.now();
  let coreConfig = null;
  let barEls = {};

  // 攔截 speechSynthesis.speak，自動套用統一語速（並維持 zh-TW）
  if (window.speechSynthesis && !window.__tcRateWrapped) {
    window.__tcRateWrapped = true;
    const origSpeak = window.speechSynthesis.speak.bind(window.speechSynthesis);
    window.speechSynthesis.speak = function (u) {
      if (u && String(u.text || '').trim()) {
        u.rate = currentRate;
        if (!u.lang || /^zh/i.test(u.lang)) u.lang = 'zh-TW';
      }
      return origSpeak(u);
    };
  }

  function escapeCsv(val) {
    const s = String(val === null || val === undefined ? '' : val);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  function exportUniformCsv(id, rows) {
    const headers = ['編號', '日期', '主題', '堂次', '題號', '結果', '提示程度', '用時', '有效的方法', '備註'];
    const today = new Date().toISOString().slice(0, 10);
    const lines = [headers.map(escapeCsv).join(',')];
    (rows || []).forEach(r => {
      lines.push([
        r.id || id || '',
        r.date || today,
        r.topic || '',
        r.lesson || '',
        r.itemNo || '',
        r.result || '',
        r.promptLevel || currentPromptLevel,
        r.durationSec !== undefined ? (r.durationSec + '秒') : '',
        r.method || '',
        r.note || ''
      ].map(escapeCsv).join(','));
    });
    const bom = '\uFEFF';
    const blob = new Blob([bom + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${id || 'teaching'}_評量紀錄_${today}.csv`;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { document.body.removeChild(a); URL.revokeObjectURL(url); }, 300);
  }

  // 工具函式：把 [國字, 注音] 轉為標準直式注音 HTML（非橫式 ruby）
  function renderVerticalZhuyin(charText, bpmf) {
    if (!bpmf) return `<span class="zy-char"><span class="zy-han">${charText}</span></span>`;
    let tone = '';
    let isLight = false;
    let body = bpmf;
    if (body.includes('˙')) { isLight = true; body = body.replace(/˙/g, ''); }
    const toneMatch = body.match(/[ˊˇˋ]/);
    if (toneMatch) { tone = toneMatch[0]; body = body.replace(/[ˊˇˋ]/g, ''); }
    const symsHtml = Array.from(body).map(ch => `<span>${ch}</span>`).join('');
    return `<span class="zy-char"><span class="zy-han">${charText}</span><span class="zy-bpmf"><span class="zy-col">${isLight ? '<span class="zy-dot">˙</span>' : ''}<span class="zy-syms">${symsHtml}</span></span>${tone ? `<span class="zy-tone">${tone}</span>` : ''}</span></span>`;
  }

  function setSyncPill(status) {
    const el = barEls.syncPill;
    if (!el || !window.TeachingSync || !TeachingSync.isConfigured()) return;
    el.className = 'tc-sync-pill show';
    if (status === 'pending' || status === 'syncing') {
      el.classList.add('busy');
      el.textContent = '🔄 同步中...';
    } else if (status === 'synced') {
      el.textContent = '☁️ 已同步';
    } else {
      el.classList.add('err');
      el.textContent = '⚠️ 離線暫存';
    }
  }

  function updateProgress(prog) {
    if (!prog) return;
    const done = Number(prog.done || 0);
    const total = Number(prog.total || 0);
    const stars = Number(prog.stars || 0);
    const rem = Math.max(0, total - done);
    const pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;

    if (barEls.progText) {
      barEls.progText.textContent = total > 0
        ? `完成 ${done}/${total}（未完成 ${rem}）`
        : `已完成 ${done} 題`;
    }
    if (barEls.progFill) {
      barEls.progFill.style.width = pct + '%';
    }
    if (barEls.starPill) {
      barEls.starPill.textContent = `⭐ ${stars}`;
    }

    // 寫入統一進度摘要供 index.html 讀取
    if (coreConfig && coreConfig.id) {
      try {
        localStorage.setItem('teaching_progress_' + coreConfig.id, JSON.stringify({
          completedLessons: prog.completedLessons !== undefined ? prog.completedLessons : null,
          totalLessons: prog.totalLessons !== undefined ? prog.totalLessons : null,
          stars: stars > 0 ? stars : null,
          maxStars: prog.maxStars !== undefined ? prog.maxStars : null,
          doneItems: done,
          totalItems: total,
          updatedAt: Date.now()
        }));
      } catch (e) {}
    }
  }

  function init(config) {
    coreConfig = Object.assign({
      id: '',
      stageLabel: '小朋友', // 國小：小朋友｜國中：同學
      storageKey: '',
      getProgress: null,
      getCsvRows: null,
      onRemoteApplied: null
    }, config || {});

    const bar = document.createElement('div');
    bar.className = 'tc-shell-bar';
    bar.innerHTML = `
      <div class="tc-shell-inner">
        <div class="tc-shell-left">
          <a class="tc-home-btn" href="index.html">← 回總目錄</a>
          <span class="tc-code-pill">${coreConfig.id}</span>
          <span class="tc-prog-box">
            <span id="tcProgText">進度載入中</span>
            <span class="tc-prog-track"><span class="tc-prog-fill" id="tcProgFill" style="width:0%"></span></span>
          </span>
          <span class="tc-star-pill" id="tcStarPill">⭐ 0</span>
        </div>
        <div class="tc-shell-right">
          <div class="tc-seg-group" role="group" aria-label="語音語速">
            <button type="button" class="tc-seg-btn" data-rate="0.7">🐢 0.7x</button>
            <button type="button" class="tc-seg-btn" data-rate="0.85">👌 0.85x</button>
            <button type="button" class="tc-seg-btn" data-rate="1">🐇 1.0x</button>
          </div>
          <div class="tc-seg-group" role="group" aria-label="提示分級">
            <button type="button" class="tc-seg-btn active" data-prompt="獨立完成">獨立完成</button>
            <button type="button" class="tc-seg-btn" data-prompt="重複一次">重複一次</button>
            <button type="button" class="tc-seg-btn" data-prompt="視覺提示">視覺提示</button>
          </div>
          <button type="button" class="tc-csv-btn" id="tcCsvBtn">📥 匯出 CSV</button>
          <span class="tc-sync-pill" id="tcSyncPill"></span>
        </div>
      </div>
    `;
    document.body.insertBefore(bar, document.body.firstChild);

    barEls = {
      progText: bar.querySelector('#tcProgText'),
      progFill: bar.querySelector('#tcProgFill'),
      starPill: bar.querySelector('#tcStarPill'),
      syncPill: bar.querySelector('#tcSyncPill')
    };

    // 語速按鈕
    const rateBtns = Array.from(bar.querySelectorAll('[data-rate]'));
    function syncRateBtns() {
      rateBtns.forEach(b => b.classList.toggle('active', Number(b.dataset.rate) === currentRate));
    }
    rateBtns.forEach(b => {
      b.addEventListener('click', () => {
        currentRate = Number(b.dataset.rate);
        try { localStorage.setItem(RATE_KEY, String(currentRate)); } catch (e) {}
        syncRateBtns();
      });
    });
    syncRateBtns();

    // 提示分級按鈕
    const promptBtns = Array.from(bar.querySelectorAll('[data-prompt]'));
    promptBtns.forEach(b => {
      b.addEventListener('click', () => {
        currentPromptLevel = b.dataset.prompt;
        promptBtns.forEach(x => x.classList.toggle('active', x === b));
      });
    });

    // 統一 CSV 匯出按鈕
    bar.querySelector('#tcCsvBtn').addEventListener('click', () => {
      const rows = typeof coreConfig.getCsvRows === 'function' ? coreConfig.getCsvRows() : [];
      if (!rows || rows.length === 0) {
        alert('目前尚無作答紀錄可匯出喔！');
        return;
      }
      exportUniformCsv(coreConfig.id, rows);
    });

    // 初次更新進度
    if (typeof coreConfig.getProgress === 'function') {
      updateProgress(coreConfig.getProgress());
    }

    // 跨裝置雲端拉取
    if (window.TeachingSync && TeachingSync.isConfigured() && coreConfig.id) {
      setSyncPill('syncing');
      TeachingSync.pullOne(coreConfig.id).then(res => {
        if (res && res.changed && typeof coreConfig.onRemoteApplied === 'function') {
          coreConfig.onRemoteApplied();
        }
        if (typeof coreConfig.getProgress === 'function') updateProgress(coreConfig.getProgress());
        setSyncPill(res && res.ok ? 'synced' : 'offline');
      }).catch(() => setSyncPill('offline'));
    }
  }

  function notifySaved(stateObj) {
    const prog = (coreConfig && typeof coreConfig.getProgress === 'function') ? coreConfig.getProgress() : null;
    if (prog) updateProgress(prog);
    if (window.TeachingSync && coreConfig && coreConfig.id && coreConfig.storageKey) {
      const syncProg = prog ? {
        completedLessons: prog.completedLessons !== undefined ? prog.completedLessons : null,
        totalLessons: prog.totalLessons !== undefined ? prog.totalLessons : null,
        stars: prog.stars > 0 ? prog.stars : null,
        maxStars: prog.maxStars !== undefined ? prog.maxStars : null
      } : {};
      TeachingSync.pushOneDebounced(coreConfig.id, coreConfig.storageKey, stateObj, syncProg, setSyncPill);
    }
  }

  function getElapsedSec() {
    const sec = Math.max(1, Math.round((Date.now() - itemStartTime) / 1000));
    itemStartTime = Date.now();
    return sec;
  }

  window.TeachingCore = {
    init,
    updateProgress,
    notifySaved,
    exportUniformCsv,
    renderVerticalZhuyin,
    getRate: () => currentRate,
    getPromptLevel: () => currentPromptLevel,
    getElapsedSec
  };
})();
