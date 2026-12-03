const K = {
  CREDS: 'ipos_audit_creds',
  STORES: 'ipos_audit_stores',
  RESULT: 'ipos_audit_result',
};

function fmtDate(ms) {
  if (!ms) return '—';
  try { return new Date(Number(ms)).toLocaleString('vi-VN'); } catch (e) { return String(ms); }
}

function render() {
  chrome.storage.local.get([K.CREDS, K.STORES, K.RESULT], (o) => {
    const creds = o[K.CREDS] || null;
    const stores = o[K.STORES] || {};
    const r = o[K.RESULT] || null;
    const summary = document.getElementById('summary');
    const meta = document.getElementById('meta');
    const credsEl = document.getElementById('creds');

    if (!r) {
      summary.textContent = 'Chưa có kết quả đối soát.';
    } else if (r.error) {
      summary.innerHTML = '<span class="bad">Lỗi: ' + esc(r.error) + '</span>';
    } else {
      const n = (r.overIssued || []).length;
      summary.innerHTML = n > 0
        ? '<span class="big bad">🚨 ' + n + ' hóa đơn DƯ</span>'
        : '<span class="big ok">✅ Không có hóa đơn dư</span>';
      meta.innerHTML = 'Quét: ' + esc(r.rangeText || '') + '<br>' +
        (r.storesCount || 0) + ' cơ sở · ' + (r.cancelledCount || 0) + ' đơn sửa/hủy · ' +
        (r.invoiceCount || 0) + ' hóa đơn · lúc ' + fmtDate(r.time);
    }

    const nStores = Object.keys(stores).length;
    credsEl.innerHTML = 'Token fabi: ' + (creds && creds.authorization ? '✅ đã bắt (' + fmtDate(creds.ts) + ')' : '❌ chưa có — mở tab fabi') +
      '<br>Cơ sở đã ghi nhớ: ' + nStores;
  });
}

document.getElementById('run').addEventListener('click', () => {
  document.getElementById('summary').textContent = 'Đang chạy trong tab fabi...';
  chrome.runtime.sendMessage({ action: 'runNow' }, (resp) => {
    if (!resp || !resp.ok) {
      document.getElementById('summary').innerHTML =
        '<span class="bad">Không thấy tab fabi.ipos.vn đang mở. Mở 1 tab fabi đã đăng nhập rồi bấm lại.</span>';
    }
    setTimeout(render, 500);
  });
});

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

chrome.storage.onChanged.addListener((c, area) => { if (area === 'local') render(); });
render();
