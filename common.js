// Dùng chung cho cả fabi.js và invoice.js (nạp trước trong cùng content-script scope).
// Hằng số, khoảng ngày, và hàm vẽ banner.

const IPOS_AUDIT = {
  STORAGE_CREDS: 'ipos_audit_creds',     // {authorization, access_token, fabi_type, timezone, company_uid, brand_uid}
  STORAGE_STORES: 'ipos_audit_stores',   // { store_uid: {brand_uid, company_uid, ts} }
  STORAGE_RESULT: 'ipos_audit_result',   // kết quả đối soát gần nhất
  STORAGE_RANGE: 'ipos_audit_range',     // override khoảng ngày { startYmd, following } hoặc null
  STORAGE_PROGRESS: 'ipos_audit_progress', // tiến độ đang chạy { done, total, ts } hoặc null
  TZ_MS: 7 * 3600 * 1000,                // Asia/Bangkok, trùng x-client-timezone 25200000
  BANNER_ID: 'ipos-cancel-audit-banner',
};

// Khoảng ngày mặc định: 2 ngày (00:00 hôm qua -> 23:59:59.999 hôm nay, giờ +7)
function iposAuditDefaultRange(nowMs) {
  const now = (nowMs == null) ? Date.now() : nowMs;
  const tz = IPOS_AUDIT.TZ_MS;
  const today0 = Math.floor((now + tz) / 86400000) * 86400000 - tz;
  return { start: today0 - 86400000, end: today0 + 86400000 - 1 };
}

// Ngày bắt đầu 'YYYY-MM-DD' + số ngày liền sau -> epoch ms (giờ +7).
// following = 0 -> đúng 1 ngày; following = 1 -> 2 ngày (ngày bắt đầu + 1 ngày sau). Trả null nếu sai.
function iposRangeFromStart(startYmd, following) {
  if (!startYmd) return null;
  const s = Date.parse(startYmd + 'T00:00:00.000+07:00');
  if (isNaN(s)) return null;
  const f = Math.max(0, parseInt(following, 10) || 0);
  return { start: s, end: s + (f + 1) * 86400000 - 1 };
}

// epoch ms -> 'YYYY-MM-DD' theo giờ +7 (để đổ vào <input type=date>)
function iposMsToYmd(ms) {
  const d = new Date(Number(ms) + IPOS_AUDIT.TZ_MS);
  const p = (n) => String(n).padStart(2, '0');
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate());
}

function iposFmtMoney(n) {
  const v = Number(n || 0);
  try { return v.toLocaleString('vi-VN'); } catch (e) { return String(v); }
}
function iposFmtDate(ms) {
  const n = Number(ms);
  if (!n) return '';
  try { return new Date(n).toLocaleString('vi-VN'); } catch (e) { return String(ms); }
}
function iposFmtDay(ms) {
  const n = Number(ms);
  if (!n) return '';
  try { return new Date(n).toLocaleDateString('vi-VN'); } catch (e) { return String(ms); }
}

// Vẽ / cập nhật banner trên cùng của trang. result = object từ chrome.storage, hoặc null.
function iposRenderBanner(result, ctx) {
  ctx = ctx || {};
  let el = document.getElementById(IPOS_AUDIT.BANNER_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = IPOS_AUDIT.BANNER_ID;
    el.style.cssText =
      'position:relative;z-index:2147483647;font:13px/1.4 system-ui,Arial,sans-serif;' +
      'padding:8px 14px;box-sizing:border-box;width:100%;color:#fff;';
    if (document.body) document.body.insertBefore(el, document.body.firstChild);
  }

  // Màu nền tổng
  let bg = '#555';
  if (result && !result.error) {
    const nOver = (result.overIssued || []).length;
    const nMiss = (result.missing || []).length;
    bg = nOver > 0 ? '#b00020' : (nMiss > 0 ? '#b26a00' : '#1b7a3d');
  } else if (result && result.error) {
    bg = '#b00020';
  }
  el.style.background = bg;

  // --- Hàng điều khiển (1 dòng): tiêu đề + ngày bắt đầu + số ngày liền sau + nút ---
  const def = iposAuditDefaultRange();
  const startYmd = result && result.start ? iposMsToYmd(result.start) : iposMsToYmd(def.start);
  const following = (result && result.start && result.end)
    ? Math.max(0, Math.round((result.end - result.start + 1) / 86400000) - 1)
    : 1;
  const inpCss = 'color:#111;background:#fff;border:0;border-radius:4px;padding:3px 6px;font-size:12px;';

  let html = '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px">' +
    '<b style="font-size:14px">🔎 Đối soát hóa đơn VAT</b>' +
    '<label style="font-size:12px;color:#fff">Ngày bắt đầu <input type="date" id="ipos-start" value="' + startYmd + '" style="' + inpCss + '"></label>' +
    '<label style="font-size:12px;color:#fff">+ số ngày liền sau <input type="number" id="ipos-days" min="0" value="' + following + '" style="' + inpCss + 'width:52px;text-align:center"></label>' +
    '<button id="ipos-audit-run" style="' + iposBtnCss('#fff', '#111') + '">↻ Chạy</button>' +
    '<button id="ipos-audit-2d" style="' + iposBtnCss('rgba(255,255,255,.25)', '#fff') + '">Mặc định</button>' +
    '<button id="ipos-audit-hide" style="' + iposBtnCss('rgba(255,255,255,.25)', '#fff') + '">Ẩn</button>';
  if (result && !result.error) {
    html += '<span style="margin-left:auto;font-size:11px;opacity:.85">' +
      (result.storesCount || 0) + ' cơ sở · ' + (result.cancelledCount || 0) + ' sửa/hủy · ' +
      (result.invoiceCount || 0) + ' dòng HĐ · ' + iposEsc(iposFmtDate(result.time)) + '</span>';
  }
  html += '</div>';

  // --- Nội dung ---
  if (!result) {
    html += '<div style="margin-top:6px">Chưa có dữ liệu. ' +
      (ctx.where === 'invoice'
        ? 'Mở 1 tab <b>fabi.ipos.vn</b> đã đăng nhập rồi bấm Chạy.'
        : 'Chờ bắt token fabi — mở một báo cáo bất kỳ trên fabi rồi bấm Chạy.') + '</div>';
  } else if (result.error) {
    html += '<div style="margin-top:6px">⚠️ Lỗi: ' + iposEsc(result.error) + '</div>';
  } else {
    const over = result.overIssued || [];
    const missing = result.missing || [];

    // Hai mục cạnh nhau (tận dụng chiều rộng)
    html += '<div style="display:flex;flex-wrap:wrap;gap:10px;margin-top:6px">';

    // Mục 1: DƯ
    html += '<div style="flex:1 1 360px;min-width:300px">';
    if (over.length > 0) {
      html += '<div>🚨 <b>DƯ (' + over.length + ')</b> — đơn hủy/sửa mà vẫn xuất HĐ</div>';
      html += iposTable(
        ['Số HĐ', 'Ngày', 'Tiền', 'Người mua', 'tran_id'],
        over.map((r) => [
          { v: r.vat_invoice_number, bold: true },
          { v: iposFmtDay(r.vat_invoice_date) },
          { v: iposFmtMoney(r.total_amount), right: true },
          { v: r.buyer || '' },
          { v: r.tran_id, small: true },
        ]),
        '#f3d6da'
      );
    } else {
      html += '<div>✅ <b>Không có hóa đơn dư.</b></div>';
    }
    html += '</div>';

    // Mục 2: THIẾU
    html += '<div style="flex:1 1 360px;min-width:300px">';
    if (missing.length > 0) {
      html += '<div>⚠️ <b>THIẾU (' + missing.length + ')</b> — có tiền nhưng chưa xuất VAT</div>';
      html += iposTable(
        ['Mã đơn', 'Tiền', 'Cơ sở', 'Ngày', 'tran_id'],
        missing.map((r) => [
          { v: r.order_no || '', bold: true },
          { v: iposFmtMoney(r.total_amount), right: true },
          { v: r.store_name || r.store_uid || '' },
          { v: iposFmtDay(r.date) },
          { v: r.tran_id, small: true },
        ]),
        '#f5e3c0'
      );
    } else {
      html += '<div>✅ <b>Không sót hóa đơn nào.</b></div>';
    }
    html += '</div>';

    html += '</div>'; // end flex
  }

  // Khối debug (gấp lại)
  if (result && result.debugSedKeys) {
    html += '<details style="margin-top:4px;font-size:11px;opacity:.85"><summary>debug field</summary>' +
      '<code style="display:block;white-space:pre-wrap;color:#fff">' + iposEsc(result.debugSedKeys) + '</code></details>';
  }

  el.innerHTML = html;
  iposWireBtns(el, ctx);
}

function iposBtnCss(bg, color) {
  return 'cursor:pointer;border:0;border-radius:6px;padding:4px 10px;font-size:12px;font-weight:600;background:' + bg + ';color:' + color + ';';
}

function iposWireBtns(el, ctx) {
  const run = el.querySelector('#ipos-audit-run');
  const quick2 = el.querySelector('#ipos-audit-2d');
  const hide = el.querySelector('#ipos-audit-hide');
  const startInp = el.querySelector('#ipos-start');
  const daysInp = el.querySelector('#ipos-days');

  async function triggerWithRange(startYmd, following) {
    iposStartLoading();
    try {
      if (startYmd) {
        await chrome.storage.local.set({ [IPOS_AUDIT.STORAGE_RANGE]: { startYmd, following } });
      } else {
        await chrome.storage.local.remove(IPOS_AUDIT.STORAGE_RANGE);
      }
    } catch (e) {}
    if (typeof ctx.onRun === 'function') ctx.onRun();
  }

  if (run) run.onclick = () => triggerWithRange(
    startInp && startInp.value,
    daysInp ? daysInp.value : 1
  );
  if (quick2) quick2.onclick = () => {
    const d = iposAuditDefaultRange();
    const ymd = iposMsToYmd(d.start);
    if (startInp) startInp.value = ymd;
    if (daysInp) daysInp.value = 1;
    triggerWithRange(ymd, 1);
  };
  if (hide) hide.onclick = () => { el.style.display = 'none'; };
}

function iposEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Dòng trạng thái tải (tạo nếu chưa có). Tồn tại cho tới lần render kết quả kế tiếp.
function iposStatusEl() {
  const banner = document.getElementById(IPOS_AUDIT.BANNER_ID);
  if (!banner) return null;
  let st = banner.querySelector('#ipos-audit-status');
  if (!st) {
    st = document.createElement('div');
    st.id = 'ipos-audit-status';
    st.style.cssText = 'margin-top:8px;font-size:13px;font-weight:600;background:rgba(0,0,0,.18);' +
      'padding:6px 10px;border-radius:6px;display:inline-block';
    banner.appendChild(st);
  }
  return st;
}
function iposStartLoading() {
  const banner = document.getElementById(IPOS_AUDIT.BANNER_ID);
  if (banner) {
    const run = banner.querySelector('#ipos-audit-run');
    if (run) { run.textContent = '⏳ Đang chạy...'; run.disabled = true; run.style.opacity = '.6'; run.style.cursor = 'wait'; }
  }
  const st = iposStatusEl();
  if (st) st.textContent = '⏳ Đang tải dữ liệu từ posapi.ipos.vn...';
}
function iposShowProgress(done, total) {
  const st = iposStatusEl();
  if (st) st.textContent = '⏳ Đang quét cơ sở ' + done + '/' + total + '...';
}

// headers: string[]; rows: Array<Array<{v, bold?, right?, small?}>>; headBg: màu nền hàng tiêu đề
function iposTable(headers, rows, headBg) {
  const cellBorder = ';border:1px solid #c9c9c9';
  let h = '<table style="width:100%;margin-top:4px;border-collapse:collapse;background:#fff;color:#222;font-size:12px;table-layout:auto;border:1px solid #c9c9c9">';
  h += '<tr style="text-align:left;background:' + (headBg || '#eee') + '">';
  for (const head of headers) h += '<th style="padding:4px 8px;font-weight:700' + cellBorder + '">' + iposEsc(head) + '</th>';
  h += '</tr>';
  for (const row of rows) {
    h += '<tr>';
    for (const cell of row) {
      let style = 'padding:4px 8px' + cellBorder + (cell.bold ? ';font-weight:600' : '') + (cell.right ? ';text-align:right' : '');
      if (cell.small) style += ';font-size:10px;color:#888;word-break:break-all';
      h += '<td style="' + style + '">' + iposEsc(cell.v) + '</td>';
    }
    h += '</tr>';
  }
  h += '</table>';
  return h;
}
