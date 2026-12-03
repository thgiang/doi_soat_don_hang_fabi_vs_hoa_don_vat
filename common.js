// Dùng chung cho cả fabi.js và invoice.js (nạp trước trong cùng content-script scope).
// Hằng số, khoảng ngày, và hàm vẽ banner.

const IPOS_AUDIT = {
  STORAGE_CREDS: 'ipos_audit_creds',     // {authorization, access_token, fabi_type, timezone, company_uid, brand_uid}
  STORAGE_STORES: 'ipos_audit_stores',   // { store_uid: {brand_uid, company_uid, ts} }
  STORAGE_RESULT: 'ipos_audit_result',   // kết quả đối soát gần nhất
  STORAGE_RANGE: 'ipos_audit_range',     // override khoảng ngày { startYmd, endYmd } hoặc null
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

// Chuyển override 'YYYY-MM-DD' -> epoch ms (theo giờ +7). Trả null nếu không hợp lệ.
function iposYmdToRange(startYmd, endYmd) {
  if (!startYmd || !endYmd) return null;
  const s = Date.parse(startYmd + 'T00:00:00.000+07:00');
  const e = Date.parse(endYmd + 'T23:59:59.999+07:00');
  if (isNaN(s) || isNaN(e) || e < s) return null;
  return { start: s, end: e };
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

  // --- Hàng điều khiển (1 dòng): tiêu đề + chọn ngày + nút ---
  const def = iposAuditDefaultRange();
  const fromYmd = result && result.start ? iposMsToYmd(result.start) : iposMsToYmd(def.start);
  const toYmd = result && result.end ? iposMsToYmd(result.end) : iposMsToYmd(def.end);

  let html = '<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px">' +
    '<b style="font-size:14px">🔎 Đối soát hóa đơn VAT</b>' +
    '<label style="font-size:12px">Từ <input type="date" id="ipos-from" value="' + fromYmd + '" style="font-size:12px"></label>' +
    '<label style="font-size:12px">đến <input type="date" id="ipos-to" value="' + toYmd + '" style="font-size:12px"></label>' +
    '<button id="ipos-audit-run" style="' + iposBtnCss('#fff', '#111') + '">↻ Chạy</button>' +
    '<button id="ipos-audit-2d" style="' + iposBtnCss('rgba(255,255,255,.25)', '#fff') + '">2 ngày</button>' +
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
  const from = el.querySelector('#ipos-from');
  const to = el.querySelector('#ipos-to');

  async function triggerWithRange(startYmd, endYmd) {
    try {
      if (startYmd && endYmd) {
        await chrome.storage.local.set({ [IPOS_AUDIT.STORAGE_RANGE]: { startYmd, endYmd } });
      } else {
        await chrome.storage.local.remove(IPOS_AUDIT.STORAGE_RANGE);
      }
    } catch (e) {}
    if (typeof ctx.onRun === 'function') ctx.onRun();
  }

  if (run) run.onclick = () => triggerWithRange(from && from.value, to && to.value);
  if (quick2) quick2.onclick = () => {
    const d = iposAuditDefaultRange();
    if (from) from.value = iposMsToYmd(d.start);
    if (to) to.value = iposMsToYmd(d.end);
    triggerWithRange(null, null);
  };
  if (hide) hide.onclick = () => { el.style.display = 'none'; };
}

function iposEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// headers: string[]; rows: Array<Array<{v, bold?, right?, small?}>>; headBg: màu nền hàng tiêu đề
function iposTable(headers, rows, headBg) {
  let h = '<table style="width:100%;margin-top:4px;border-collapse:collapse;background:#fff;color:#222;border-radius:6px;overflow:hidden;font-size:12px;table-layout:auto">';
  h += '<tr style="text-align:left;background:' + (headBg || '#eee') + '">';
  for (const head of headers) h += '<th style="padding:4px 8px">' + iposEsc(head) + '</th>';
  h += '</tr>';
  for (const row of rows) {
    h += '<tr style="border-top:1px solid #eee">';
    for (const cell of row) {
      let style = 'padding:4px 8px' + (cell.bold ? ';font-weight:600' : '') + (cell.right ? ';text-align:right' : '');
      if (cell.small) style += ';font-size:10px;color:#888;word-break:break-all';
      h += '<td style="' + style + '">' + iposEsc(cell.v) + '</td>';
    }
    h += '</tr>';
  }
  h += '</table>';
  return h;
}
