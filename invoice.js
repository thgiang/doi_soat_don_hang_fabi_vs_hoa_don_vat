// Chạy trên invoice.ipos.vn (isolated world). KHÔNG gọi API (ở đây không có token fabi),
// chỉ đọc kết quả đối soát gần nhất từ chrome.storage và vẽ banner. Nút "Chạy lại" nhờ
// background chuyển lệnh sang tab fabi.ipos.vn đang mở.
(function () {
  'use strict';

  function requestRun() {
    const el = document.getElementById(IPOS_AUDIT.BANNER_ID);
    if (el) {
      const run = el.querySelector('#ipos-audit-run');
      if (run) run.textContent = 'Đang chạy trong tab fabi...';
    }
    chrome.runtime.sendMessage({ action: 'runNow' }, (resp) => {
      if (!resp || !resp.ok) {
        render({ error: 'Không tìm thấy tab fabi.ipos.vn đang mở. Mở 1 tab fabi đã đăng nhập rồi bấm lại.' });
      }
      // kết quả thật sẽ tới qua storage.onChanged
    });
  }

  function render(result) {
    iposRenderBanner(result, { where: 'invoice', onRun: requestRun });
  }

  async function init() {
    const s = await chrome.storage.local.get(IPOS_AUDIT.STORAGE_RESULT);
    const last = s[IPOS_AUDIT.STORAGE_RESULT];
    // Lúc mở: bỏ qua lỗi cũ còn lưu, chỉ hiện kết quả tốt gần nhất (hoặc "chưa chạy").
    render(last && !last.error ? last : null);
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes[IPOS_AUDIT.STORAGE_RESULT]) {
      render(changes[IPOS_AUDIT.STORAGE_RESULT].newValue || null);
    } else if (changes[IPOS_AUDIT.STORAGE_PROGRESS]) {
      const p = changes[IPOS_AUDIT.STORAGE_PROGRESS].newValue;
      if (p) iposShowProgress(p.done, p.total);
    }
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
