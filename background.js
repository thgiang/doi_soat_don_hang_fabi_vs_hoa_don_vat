// Service worker: chuyển lệnh "runNow" từ popup / tab invoice sang một tab fabi.ipos.vn,
// và bắn thông báo desktop khi phát hiện hóa đơn dư.

const NOTIF_ID = 'ipos-cancel-audit-alert';

function runInFabiTab(sendResponse) {
  chrome.tabs.query({ url: '*://fabi.ipos.vn/*' }, (tabs) => {
    if (!tabs || tabs.length === 0) {
      sendResponse({ ok: false, reason: 'no_fabi_tab' });
      return;
    }
    let answered = false;
    const done = (r) => { if (!answered) { answered = true; sendResponse(r); } };
    // gửi tới tab fabi đầu tiên; nếu lỗi thử tab kế
    let i = 0;
    const tryNext = () => {
      if (i >= tabs.length) { done({ ok: false, reason: 'all_failed' }); return; }
      const t = tabs[i++];
      chrome.tabs.sendMessage(t.id, { action: 'runNow' }, (resp) => {
        if (chrome.runtime.lastError || !resp) { tryNext(); return; }
        done({ ok: true });
      });
    };
    tryNext();
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.action === 'runNow') {
    runInFabiTab(sendResponse);
    return true; // async
  }
  // Proxy gọi posapi.ipos.vn TỪ service worker: có host_permissions nên KHÔNG dính CORS
  // (content-script gọi thẳng hay bị 'Failed to fetch' khi iPOS đổi CORS).
  if (msg && msg.action === 'apiGet' && msg.url) {
    fetch(msg.url, { method: 'GET', headers: msg.headers || {}, credentials: 'include' })
      .then(async (res) => {
        let body = '';
        try { body = await res.text(); } catch (e) {}
        sendResponse({ ok: res.ok, status: res.status, body: body });
      })
      .catch((e) => sendResponse({ ok: false, status: 0, error: String((e && e.message) || e) }));
    return true; // async
  }
  if (msg && msg.action === 'auditDone') {
    const over = msg.count || 0;
    const miss = msg.missing || 0;
    if (msg.error) {
      notify('⚠️ Đối soát lỗi', String(msg.error));
    } else if (over > 0 || miss > 0) {
      const parts = [];
      if (over > 0) parts.push(over + ' hóa đơn DƯ');
      if (miss > 0) parts.push(miss + ' đơn THIẾU hóa đơn');
      notify('🚨 ' + parts.join(' · '), 'Bấm để mở trang kiểm tra.');
    } else {
      chrome.notifications.clear(NOTIF_ID);
    }
  }
});

function notify(title, message) {
  try {
    chrome.notifications.create(NOTIF_ID, {
      type: 'basic',
      iconUrl: 'icon128.png',
      title: title,
      message: message,
      priority: 2,
      requireInteraction: true,
    });
  } catch (e) {}
}

chrome.notifications.onClicked.addListener((id) => {
  if (id !== NOTIF_ID) return;
  chrome.notifications.clear(NOTIF_ID);
  chrome.tabs.query({ url: ['*://invoice.ipos.vn/*', '*://fabi.ipos.vn/*'] }, (tabs) => {
    if (tabs && tabs.length) {
      chrome.tabs.update(tabs[0].id, { active: true });
      if (tabs[0].windowId != null) chrome.windows.update(tabs[0].windowId, { focused: true });
    }
  });
});
