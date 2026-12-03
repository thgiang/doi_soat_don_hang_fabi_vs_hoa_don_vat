// Dùng chung cho cả fabi.js và invoice.js (nạp trước trong cùng content-script scope).
// Hằng số, khoảng ngày, và hàm vẽ banner.

const IPOS_AUDIT = {
  STORAGE_CREDS: 'ipos_audit_creds',     // {authorization, access_token, fabi_type, timezone, company_uid, brand_uid}
  STORAGE_STORES: 'ipos_audit_stores',   // { store_uid: lastSeenMs }
  STORAGE_RESULT: 'ipos_audit_result',   // kết quả đối soát gần nhất
  TZ_MS: 7 * 3600 * 1000,                // Asia/Bangkok, trùng x-client-timezone 25200000
  BANNER_ID: 'ipos-cancel-audit-banner',
};

// Khoảng 2 ngày: 00:00 hôm qua -> 23:59:59.999 hôm nay (giờ +7)
function iposAuditDateRange(nowMs) {
  const now = (nowMs == null) ? Date.now() : nowMs;
  const tz = IPOS_AUDIT.TZ_MS;
  const today0 = Math.floor((now + tz) / 86400000) * 86400000 - tz; // 00:00 hôm nay (+7) theo epoch ms
  const start = today0 - 86400000;        // 00:00 hôm qua
  const end = today0 + 86400000 - 1;      // 23:59:59.999 hôm nay
  return { start, end };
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

// Vẽ / cập nhật banner trên cùng của trang. result = object từ chrome.storage, hoặc null.
function iposRenderBanner(result, ctx) {
  ctx = ctx || {};
  let el = document.getElementById(IPOS_AUDIT.BANNER_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = IPOS_AUDIT.BANNER_ID;
    el.style.cssText =
      'position:relative;z-index:2147483647;font:13px/1.5 system-ui,Arial,sans-serif;' +
      'padding:10px 16px;box-sizing:border-box;width:100%;color:#fff;';
    if (document.body) document.body.insertBefore(el, document.body.firstChild);
  }

  if (!result) {
    el.style.background = '#555';
    el.innerHTML = '🔎 <b>Đối soát đơn hủy iPOS</b> — chưa có dữ liệu. ' +
      (ctx.where === 'invoice'
        ? 'Mở 1 tab <b>fabi.ipos.vn</b> đã đăng nhập để chạy đối soát.'
        : 'Đang chờ bắt token fabi... hãy mở một báo cáo bất kỳ trên fabi.') +
      iposBtns(ctx);
    iposWireBtns(el, ctx);
    return;
  }

  if (result.error) {
    el.style.background = '#b00020';
    el.innerHTML = '⚠️ <b>Đối soát đơn hủy iPOS</b> — lỗi: ' + iposEsc(result.error) + iposBtns(ctx);
    iposWireBtns(el, ctx);
    return;
  }

  const over = result.overIssued || [];
  const missing = result.missing || [];
  const nOver = over.length;
  const nMiss = missing.length;
  // Đỏ nếu có DƯ; cam nếu không dư nhưng có THIẾU; xanh nếu sạch cả hai
  el.style.background = nOver > 0 ? '#b00020' : (nMiss > 0 ? '#b26a00' : '#1b7a3d');

  let html = '<div style="font-size:14px;margin-bottom:4px"><b>🔎 Đối soát hóa đơn VAT (2 ngày)</b></div>';

  // ----- Mục 1: Hóa đơn DƯ (đơn hủy/sửa mà vẫn xuất HĐ) -----
  if (nOver > 0) {
    html += '<div style="margin-top:6px">🚨 <b>CÓ ' + nOver + ' HÓA ĐƠN DƯ</b> — đơn đã hủy/sửa nhưng hóa đơn VAT vẫn đã xuất:</div>';
    html += iposTable(
      ['Số HĐ', 'tran_id', 'Ngày HĐ', 'Tiền', 'Người mua', 'Trạng thái đơn'],
      over.map((r) => [
        { v: r.vat_invoice_number, bold: true },
        { v: r.tran_id },
        { v: iposFmtDate(r.vat_invoice_date) },
        { v: iposFmtMoney(r.total_amount), right: true },
        { v: r.buyer || '' },
        { v: r.order_status || '' },
      ]),
      '#f3d6da'
    );
  } else {
    html += '<div style="margin-top:6px">✅ <b>Không có hóa đơn dư.</b></div>';
  }

  // ----- Mục 2: Đơn THIẾU hóa đơn (total>0 nhưng chưa xuất VAT) -----
  if (nMiss > 0) {
    html += '<div style="margin-top:10px">⚠️ <b>CÓ ' + nMiss + ' ĐƠN THIẾU HÓA ĐƠN</b> — có tiền (>0) nhưng chưa xuất VAT:</div>';
    html += iposTable(
      ['Mã đơn', 'tran_id', 'Tiền', 'Cơ sở', 'Ngày'],
      missing.map((r) => [
        { v: r.order_no || '', bold: true },
        { v: r.tran_id },
        { v: iposFmtMoney(r.total_amount), right: true },
        { v: r.store_name || r.store_uid || '' },
        { v: iposFmtDate(r.date) },
      ]),
      '#f5e3c0'
    );
  } else {
    html += '<div style="margin-top:10px">✅ <b>Không sót hóa đơn nào.</b></div>';
  }

  html += '<div style="margin-top:8px;font-size:12px;opacity:.9">' +
    'Quét: ' + (result.rangeText || '') + ' · ' +
    (result.storesCount || 0) + ' cơ sở · ' +
    (result.cancelledCount || 0) + ' đơn sửa/hủy · ' +
    (result.invoiceCount || 0) + ' dòng hóa đơn VAT · ' +
    'lúc ' + iposEsc(iposFmtDate(result.time)) + '</div>';

  // Khối debug: field của dòng sale-edit-delete đầu tiên (để chốt đúng field "đơn hủy")
  if (result.debugSedKeys) {
    html += '<details style="margin-top:4px;font-size:11px;opacity:.85"><summary>debug: field dòng sale-edit-delete</summary>' +
      '<code style="display:block;white-space:pre-wrap;color:#fff">' + iposEsc(result.debugSedKeys) + '</code></details>';
  }
  html += iposBtns(ctx);

  el.innerHTML = html;
  iposWireBtns(el, ctx);
}

function iposBtns(ctx) {
  return '<div style="margin-top:8px">' +
    '<button id="ipos-audit-run" style="cursor:pointer;border:0;border-radius:6px;padding:6px 12px;' +
    'background:#fff;color:#111;font-weight:600">↻ Chạy lại đối soát</button>' +
    '<button id="ipos-audit-hide" style="cursor:pointer;border:0;border-radius:6px;padding:6px 12px;' +
    'margin-left:8px;background:rgba(255,255,255,.25);color:#fff">Ẩn</button></div>';
}
function iposWireBtns(el, ctx) {
  const run = el.querySelector('#ipos-audit-run');
  const hide = el.querySelector('#ipos-audit-hide');
  if (run) run.onclick = () => { if (typeof ctx.onRun === 'function') ctx.onRun(); };
  if (hide) hide.onclick = () => { el.style.display = 'none'; };
}

function iposEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// headers: string[]; rows: Array<Array<{v, bold?, right?}>>; headBg: màu nền hàng tiêu đề
function iposTable(headers, rows, headBg) {
  let h = '<table style="width:100%;margin-top:6px;border-collapse:collapse;background:#fff;color:#222;border-radius:6px;overflow:hidden;font-size:12px">';
  h += '<tr style="text-align:left;background:' + (headBg || '#eee') + '">';
  for (const head of headers) h += '<th style="padding:5px 8px">' + iposEsc(head) + '</th>';
  h += '</tr>';
  for (const row of rows) {
    h += '<tr style="border-top:1px solid #eee">';
    for (const cell of row) {
      const style = 'padding:5px 8px' + (cell.bold ? ';font-weight:600' : '') + (cell.right ? ';text-align:right' : '');
      h += '<td style="' + style + '">' + iposEsc(cell.v) + '</td>';
    }
    h += '</tr>';
  }
  h += '</table>';
  return h;
}
