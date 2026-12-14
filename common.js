// Dùng chung cho cả fabi.js và invoice.js (nạp trước trong cùng content-script scope).
// Hằng số, khoảng ngày, và giao diện: 1 ribbon nhỏ ở góc + overlay chi tiết khi bấm.

const IPOS_AUDIT = {
  STORAGE_CREDS: 'ipos_audit_creds',
  STORAGE_STORES: 'ipos_audit_stores',
  STORAGE_RESULT: 'ipos_audit_result',
  STORAGE_RANGE: 'ipos_audit_range',       // { startYmd, following } hoặc null
  STORAGE_PROGRESS: 'ipos_audit_progress', // { done, total, ts } hoặc null
  TZ_MS: 7 * 3600 * 1000,
  BANNER_ID: 'ipos-cancel-audit-ribbon',
  OVERLAY_ID: 'ipos-cancel-audit-overlay',
};

const IPOS_COL = { ok: '#1b7a3d', warn: '#b26a00', bad: '#b00020', idle: '#555', load: '#1b6fd6' };

// Khoảng ngày mặc định: 2 ngày (00:00 hôm qua -> 23:59:59.999 hôm nay, giờ +7)
function iposAuditDefaultRange(nowMs) {
  const now = (nowMs == null) ? Date.now() : nowMs;
  const tz = IPOS_AUDIT.TZ_MS;
  const today0 = Math.floor((now + tz) / 86400000) * 86400000 - tz;
  return { start: today0 - 86400000, end: today0 + 86400000 - 1 };
}
// Ngày bắt đầu + số ngày liền sau -> epoch ms (giờ +7). following=1 -> 2 ngày.
function iposRangeFromStart(startYmd, following) {
  if (!startYmd) return null;
  const s = Date.parse(startYmd + 'T00:00:00.000+07:00');
  if (isNaN(s)) return null;
  const f = Math.max(0, parseInt(following, 10) || 0);
  return { start: s, end: s + (f + 1) * 86400000 - 1 };
}
function iposMsToYmd(ms) {
  const d = new Date(Number(ms) + IPOS_AUDIT.TZ_MS);
  const p = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
}
function iposFmtMoney(n) { const v = Number(n || 0); try { return v.toLocaleString('vi-VN'); } catch (e) { return String(v); } }
function iposFmtDate(ms) { const n = Number(ms); if (!n) return ''; try { return new Date(n).toLocaleString('vi-VN'); } catch (e) { return String(ms); } }
function iposFmtDay(ms) { const n = Number(ms); if (!n) return ''; try { return new Date(n).toLocaleDateString('vi-VN'); } catch (e) { return String(ms); } }
function iposEsc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

// Tạo (1 lần) ribbon + overlay; giữ nguyên trạng thái mở/đóng của overlay khi vẽ lại.
function iposEnsureEls(ctx) {
  let ribbon = document.getElementById(IPOS_AUDIT.BANNER_ID);
  if (!ribbon) {
    ribbon = document.createElement('div');
    ribbon.id = IPOS_AUDIT.BANNER_ID;
    ribbon.style.cssText =
      'position:fixed;bottom:16px;left:16px;z-index:2147483647;cursor:pointer;' +
      'font:600 13px/1.3 system-ui,Arial,sans-serif;color:#fff;padding:9px 14px;' +
      'border-radius:999px;box-shadow:0 3px 12px rgba(0,0,0,.35);user-select:none;max-width:320px';
    document.body.appendChild(ribbon);
  }
  let overlay = document.getElementById(IPOS_AUDIT.OVERLAY_ID);
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = IPOS_AUDIT.OVERLAY_ID;
    overlay.style.cssText =
      'position:fixed;inset:0;z-index:2147483646;background:rgba(0,0,0,.55);display:none;';
    overlay.innerHTML = '<div id="ipos-audit-panel" style="background:#fff;color:#222;max-width:1100px;width:92%;' +
      'max-height:88vh;overflow:auto;border-radius:10px;margin:5vh auto;padding:16px 18px;' +
      'font:13px/1.45 system-ui,Arial,sans-serif;box-shadow:0 10px 40px rgba(0,0,0,.4)"></div>';
    document.body.appendChild(overlay);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.style.display = 'none'; });
  }
  ribbon.onclick = () => { overlay.style.display = overlay.style.display === 'flex' ? 'none' : 'flex'; };
  return { ribbon, overlay, panel: overlay.querySelector('#ipos-audit-panel') };
}

function iposRibbonInfo(result) {
  if (!result) return { color: IPOS_COL.idle, text: '🔎 Đối soát VAT: chưa chạy' };
  if (result.error) return { color: IPOS_COL.bad, text: '⚠ Đối soát VAT: lỗi' };
  const o = (result.overIssued || []).length, m = (result.missing || []).length;
  const partial = result.warnings && result.warnings.length;
  if (o === 0 && m === 0) {
    return partial
      ? { color: IPOS_COL.warn, text: '⚠ Chưa đủ dữ liệu (API lỗi)' }
      : { color: IPOS_COL.ok, text: '✓ Vừa vặn ' + (result.invoiceCount || 0) + ' hóa đơn' };
  }
  const suffix = partial ? ' ⚠' : '';
  if (o > 0 && m > 0) return { color: IPOS_COL.bad, text: '🚨 Dư ' + o + ' · sót ' + m + ' hóa đơn' + suffix };
  if (o > 0) return { color: IPOS_COL.bad, text: '🚨 Có ' + o + ' hóa đơn dư' + suffix };
  return { color: IPOS_COL.warn, text: '⚠ Có ' + m + ' hóa đơn sót' + suffix };
}

// Vẽ ribbon + nội dung overlay. result = object hoặc null.
function iposRenderBanner(result, ctx) {
  ctx = ctx || {};
  const els = iposEnsureEls(ctx);

  // Ribbon nhỏ góc màn hình
  const info = iposRibbonInfo(result);
  els.ribbon.style.background = info.color;
  els.ribbon.innerHTML = iposEsc(info.text) + ' <span style="opacity:.75;font-weight:400">›</span>';

  // Nội dung overlay — "Ngày bắt đầu" LUÔN lấy mặc định theo ngày hiện tại (không khôi
  // phục từ result/storage), để mỗi lần mở là một khoảng mới theo đúng hôm nay.
  const def = iposAuditDefaultRange();
  const startYmd = iposMsToYmd(def.start);
  const following = 1;
  const inpCss = 'color:#111;background:#fff;border:1px solid #bbb;border-radius:4px;padding:4px 6px;font-size:13px;';

  let html = '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;border-bottom:1px solid #eee;padding-bottom:10px">' +
    '<b style="font-size:15px">🔎 Đối soát hóa đơn VAT</b>' +
    '<label>Ngày bắt đầu <input type="date" id="ipos-start" value="' + startYmd + '" style="' + inpCss + '"></label>' +
    '<label>+ số ngày liền sau <input type="number" id="ipos-days" min="0" value="' + following + '" style="' + inpCss + 'width:56px;text-align:center"></label>' +
    '<button id="ipos-audit-run" style="' + iposBtnCss('#1b6fd6', '#fff') + '">↻ Chạy</button>' +
    '<button id="ipos-audit-2d" style="' + iposBtnCss('#eee', '#111') + '">Mặc định</button>' +
    '<button id="ipos-audit-close" style="' + iposBtnCss('#eee', '#111') + 'margin-left:auto">✕ Đóng</button>' +
    '</div>';

  if (result && !result.error) {
    html += '<div style="font-size:12px;color:#666;margin:8px 0">📅 Dữ liệu: <b>' + iposEsc(result.rangeText || '') + '</b> · ' +
      (result.storesCount || 0) + ' cơ sở · chạy lúc ' + iposEsc(iposFmtDate(result.time)) + '</div>';
    if (result.warnings && result.warnings.length) {
      html += '<div style="margin:8px 0;padding:8px 10px;background:#fcf0d6;border:1px solid #e3b95a;border-radius:6px;color:#7a5200;font-size:12px">' +
        '⚠️ Kết quả CHƯA đầy đủ — ' + result.warnings.length + ' lỗi khi gọi API (có thể do iPOS lỗi tạm thời). Thử bấm <b>↻ Chạy</b> lại.<br>' +
        iposEsc(result.warnings.slice(0, 6).join(' | ')) + (result.warnings.length > 6 ? ' …' : '') + '</div>';
    }
  }

  if (!result) {
    html += '<div style="margin-top:10px;color:#555">Chưa có dữ liệu. ' +
      (ctx.where === 'invoice' ? 'Mở 1 tab <b>fabi.ipos.vn</b> đã đăng nhập rồi bấm Chạy.' : 'Bấm Chạy để đối soát.') + '</div>';
  } else if (result.error) {
    html += '<div style="margin-top:10px;color:' + IPOS_COL.bad + '">⚠️ Lỗi: ' + iposEsc(result.error) + '</div>';
  } else {
    const over = result.overIssued || [], missing = result.missing || [];

    html += '<div style="margin-top:10px">';
    if (over.length > 0) {
      html += '<div style="color:' + IPOS_COL.bad + ';font-weight:700;font-size:14px">🚨 Hóa đơn DƯ (' + over.length + ') — đơn đã hủy mà vẫn xuất HĐ</div>';
      html += iposTable(['Số HĐ', 'Ngày', 'Tiền', 'Người mua', 'Cơ sở', 'tran_id'],
        over.map((r) => [
          { v: r.vat_invoice_number, bold: true }, { v: iposFmtDay(r.vat_invoice_date) },
          { v: iposFmtMoney(r.total_amount), right: true }, { v: r.buyer || '' },
          { v: r.store_name || '' }, { v: r.tran_id, small: true },
        ]), '#f3d6da');
    } else {
      html += '<div style="color:' + IPOS_COL.ok + ';font-weight:700">✅ Không có hóa đơn dư.</div>';
    }
    html += '</div>';

    html += '<div style="margin-top:16px">';
    if (missing.length > 0) {
      html += '<div style="color:' + IPOS_COL.warn + ';font-weight:700;font-size:14px">⚠️ Đơn THIẾU hóa đơn (' + missing.length + ') — có tiền nhưng chưa xuất VAT</div>';
      html += iposTable(['Mã đơn', 'Tiền', 'Cơ sở', 'Ngày', 'tran_id'],
        missing.map((r) => [
          { v: r.order_no || '', bold: true }, { v: iposFmtMoney(r.total_amount), right: true },
          { v: r.store_name || '' }, { v: iposFmtDay(r.date) }, { v: r.tran_id, small: true },
        ]), '#f5e3c0');
    } else {
      html += '<div style="color:' + IPOS_COL.ok + ';font-weight:700">✅ Không sót hóa đơn nào.</div>';
    }
    html += '</div>';
  }

  if (result && result.debugSedKeys) {
    html += '<details style="margin-top:10px;font-size:11px;color:#777"><summary>debug field</summary>' +
      '<code style="display:block;white-space:pre-wrap">' + iposEsc(result.debugSedKeys) + '</code></details>';
  }

  els.panel.innerHTML = html;
  iposWireBtns(els, ctx);
}

function iposBtnCss(bg, color) {
  return 'cursor:pointer;border:0;border-radius:6px;padding:5px 12px;font-size:13px;font-weight:600;background:' + bg + ';color:' + color + ';';
}

function iposWireBtns(els, ctx) {
  const panel = els.panel;
  const run = panel.querySelector('#ipos-audit-run');
  const quick2 = panel.querySelector('#ipos-audit-2d');
  const close = panel.querySelector('#ipos-audit-close');
  const startInp = panel.querySelector('#ipos-start');
  const daysInp = panel.querySelector('#ipos-days');

  async function triggerWithRange(startYmd, following) {
    iposStartLoading();
    try {
      if (startYmd) await chrome.storage.local.set({ [IPOS_AUDIT.STORAGE_RANGE]: { startYmd, following } });
      else await chrome.storage.local.remove(IPOS_AUDIT.STORAGE_RANGE);
    } catch (e) {}
    if (typeof ctx.onRun === 'function') ctx.onRun();
  }

  if (run) run.onclick = () => triggerWithRange(startInp && startInp.value, daysInp ? daysInp.value : 1);
  if (quick2) quick2.onclick = () => {
    const d = iposAuditDefaultRange(), ymd = iposMsToYmd(d.start);
    if (startInp) startInp.value = ymd;
    if (daysInp) daysInp.value = 1;
    triggerWithRange(ymd, 1);
  };
  if (close) close.onclick = () => { if (els.overlay) els.overlay.style.display = 'none'; };
}

// ----- Trạng thái tải -----
function iposStatusEl() {
  const panel = document.getElementById('ipos-audit-panel');
  if (!panel) return null;
  let st = panel.querySelector('#ipos-audit-status');
  if (!st) {
    st = document.createElement('div');
    st.id = 'ipos-audit-status';
    st.style.cssText = 'margin-top:10px;font-size:13px;font-weight:600;color:#1b6fd6;background:#eaf2fc;padding:8px 12px;border-radius:6px';
    panel.appendChild(st);
  }
  return st;
}
function iposSetRibbonLoading() {
  const ribbon = document.getElementById(IPOS_AUDIT.BANNER_ID);
  if (ribbon) { ribbon.style.background = IPOS_COL.load; ribbon.innerHTML = '⏳ Đối soát VAT: đang chạy...'; }
}
function iposStartLoading() {
  iposSetRibbonLoading();
  const panel = document.getElementById('ipos-audit-panel');
  if (panel) {
    const run = panel.querySelector('#ipos-audit-run');
    if (run) { run.textContent = '⏳ Đang chạy...'; run.disabled = true; run.style.opacity = '.6'; run.style.cursor = 'wait'; }
  }
  const st = iposStatusEl();
  if (st) st.textContent = '⏳ Đang tải dữ liệu từ posapi.ipos.vn...';
}
function iposShowProgress(done, total) {
  iposSetRibbonLoading();
  const st = iposStatusEl();
  if (st) st.textContent = '⏳ Đang quét cơ sở ' + done + '/' + total + '...';
}

// headers: string[]; rows: Array<Array<{v, bold?, right?, small?}>>; headBg: màu nền hàng tiêu đề
function iposTable(headers, rows, headBg) {
  const cb = ';border:1px solid #c9c9c9';
  let h = '<table style="width:100%;margin-top:6px;border-collapse:collapse;background:#fff;color:#222;font-size:12px;border:1px solid #c9c9c9">';
  h += '<tr style="text-align:left;background:' + (headBg || '#eee') + '">';
  for (const head of headers) h += '<th style="padding:5px 8px;font-weight:700' + cb + '">' + iposEsc(head) + '</th>';
  h += '</tr>';
  for (const row of rows) {
    h += '<tr>';
    for (const cell of row) {
      let style = 'padding:5px 8px' + cb + (cell.bold ? ';font-weight:600' : '') + (cell.right ? ';text-align:right' : '');
      if (cell.small) style += ';font-size:10px;color:#888;word-break:break-all';
      h += '<td style="' + style + '">' + iposEsc(cell.v) + '</td>';
    }
    h += '</tr>';
  }
  h += '</table>';
  return h;
}
