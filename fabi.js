// Chạy trên fabi.ipos.vn (isolated world). Nơi THỰC SỰ chạy đối soát vì ở đây có
// token + đúng Referer để gọi posapi.ipos.vn.
(function () {
  'use strict';

  // ---- 1) Nhận token/uid do capture.js (MAIN world) bắt được ----
  window.addEventListener('message', async (ev) => {
    const d = ev.data;
    if (!d || d.__ipos_audit__ !== true || !d.creds) return;
    const c = d.creds;
    try {
      const store = await chrome.storage.local.get([IPOS_AUDIT.STORAGE_CREDS, IPOS_AUDIT.STORAGE_STORES]);
      const creds = store[IPOS_AUDIT.STORAGE_CREDS] || {};
      if (c.authorization) creds.authorization = c.authorization;
      if (c.access_token) creds.access_token = c.access_token;
      if (c.fabi_type) creds.fabi_type = c.fabi_type;
      if (c.timezone) creds.timezone = c.timezone;
      if (c.company_uid) creds.company_uid = c.company_uid;
      if (c.brand_uid) creds.brand_uid = c.brand_uid;
      creds.ts = Date.now();

      const stores = store[IPOS_AUDIT.STORAGE_STORES] || {};
      if (c.store_uid) {
        stores[c.store_uid] = {
          brand_uid: c.brand_uid || creds.brand_uid,
          company_uid: c.company_uid || creds.company_uid,
          ts: Date.now(),
        };
      }
      await chrome.storage.local.set({
        [IPOS_AUDIT.STORAGE_CREDS]: creds,
        [IPOS_AUDIT.STORAGE_STORES]: stores,
      });
    } catch (e) {}
  });

  // ---- 2) Gọi posapi ----
  function apiHeaders(creds) {
    return {
      'Authorization': creds.authorization,
      'access_token': creds.access_token || '',
      'fabi_type': creds.fabi_type || 'pos-cms',
      'accept-language': 'vi',
      'x-client-type': 'web',
      'x-client-timezone': creds.timezone || '25200000',
      'Accept': 'application/json, text/plain, */*',
    };
  }

  async function getJson(path, params, creds) {
    const u = new URL('https://posapi.ipos.vn' + path);
    for (const k of Object.keys(params)) u.searchParams.set(k, params[k]);
    const res = await fetch(u.toString(), { method: 'GET', headers: apiHeaders(creds), credentials: 'include' });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' @ ' + path);
    return res.json();
  }

  // Lấy hết các trang của một endpoint trả {data:[], total_pages:N}.
  // Bền với trường hợp API không trả total_pages: chạy tiếp tới khi trang rỗng/chưa đầy.
  async function getAllPages(path, baseParams, creds, extra) {
    let page = 1, rows = [], pages = 0, lastTotalPages = null;
    const MAX = 50;
    const perPage = extra && extra.results_per_page ? Number(extra.results_per_page) : null;
    while (page <= MAX) {
      const params = Object.assign({}, baseParams, { page }, extra || {});
      const r = await getJson(path, params, creds);
      const data = (r && r.data) || [];
      rows = rows.concat(data);
      pages++;
      const tp = r && (r.total_pages || r.totalPages || r.total_page || (r.paging && r.paging.total_pages));
      if (tp != null) lastTotalPages = tp;
      if (tp) {
        if (page >= tp) break;
      } else {
        if (data.length === 0) break;
        if (perPage && data.length < perPage) break;
        if (!perPage) break; // không có perPage lẫn total_pages -> coi như 1 trang
      }
      page++;
    }
    return { rows, pages, totalPages: lastTotalPages };
  }

  // ---- 3) Phân loại đơn hủy (HEURISTIC — sẽ chốt chính xác khi có response mẫu) ----
  // Trả {cancelled:boolean|null, label:string}. null = chưa xác định được.
  const RE_CANCEL = /(cancel|delete|deleted|void|xóa|xoa|hủy|huy)/i;
  const RE_EDIT = /(edit|update|change|sửa|sua)/i;
  function classifyOrder(row) {
    // field cờ rõ ràng
    for (const k of ['is_delete', 'is_deleted', 'is_cancel', 'is_cancelled', 'deleted', 'cancelled']) {
      if (row[k] === 1 || row[k] === true || row[k] === '1') return { cancelled: true, label: k };
    }
    // field trạng thái dạng chuỗi
    for (const k of ['type', 'edit_type', 'action', 'action_type', 'status', 'tran_status', 'edit_delete_type', 'change_type']) {
      const v = row[k];
      if (typeof v !== 'string') continue;
      if (RE_CANCEL.test(v)) return { cancelled: true, label: k + '=' + v };
      if (RE_EDIT.test(v)) return { cancelled: false, label: k + '=' + v };
    }
    return { cancelled: null, label: '' };
  }

  // ---- 4) Đối soát ----
  async function runAudit() {
    const store = await chrome.storage.local.get([IPOS_AUDIT.STORAGE_CREDS, IPOS_AUDIT.STORAGE_STORES, IPOS_AUDIT.STORAGE_RANGE]);
    const creds = store[IPOS_AUDIT.STORAGE_CREDS];
    const stores = store[IPOS_AUDIT.STORAGE_STORES] || {};
    const override = store[IPOS_AUDIT.STORAGE_RANGE];
    if (!creds || !creds.authorization) {
      return saveResult({ error: 'Chưa bắt được token fabi. Hãy mở một báo cáo bất kỳ trên fabi rồi chạy lại.' });
    }
    const storeUids = Object.keys(stores);
    if (storeUids.length === 0) {
      return saveResult({ error: 'Chưa thấy cửa hàng nào. Mở báo cáo của từng cơ sở trên fabi một lần để extension ghi nhớ store_uid.' });
    }

    const range = (override && iposRangeFromStart(override.startYmd, override.following)) || iposAuditDefaultRange();
    const { start, end } = range;
    const rangeText = iposFmtDate(start) + ' → ' + iposFmtDate(end);

    iposStartLoading();

    try {
      let cancelledMap = new Map();   // tran_id -> {label, store_uid}
      let sedTotal = 0;
      let invoiceRows = [];
      let debugSedKeys = null;
      let detectedCancelField = false;
      const perStore = [];            // chẩn đoán từng cơ sở

      for (let si = 0; si < storeUids.length; si++) {
        const su = storeUids[si];
        iposShowProgress(si + 1, storeUids.length);
        try { await chrome.storage.local.set({ [IPOS_AUDIT.STORAGE_PROGRESS]: { done: si + 1, total: storeUids.length, ts: Date.now() } }); } catch (e) {}
        const meta = stores[su] || {};
        const base = {
          company_uid: meta.company_uid || creds.company_uid,
          brand_uid: meta.brand_uid || creds.brand_uid,
          store_uid: su,
          start_date: start,
          end_date: end,
        };
        if (!base.company_uid || !base.brand_uid) { perStore.push(su + ': THIẾU company/brand_uid'); continue; }

        // Đơn sửa/hủy
        const sedRes = await getAllPages('/api/v3/pos-cms/report/sale-edit-delete', base, creds, { store_open_at: 0 });
        const sed = sedRes.rows;
        sedTotal += sed.length;
        for (const row of sed) {
          if (!debugSedKeys && row && typeof row === 'object') {
            debugSedKeys = 'sale-edit-delete keys: ' + Object.keys(row).join(', ');
          }
          const tid = row && row.tran_id;
          if (!tid) continue;
          const cls = classifyOrder(row);
          if (cls.cancelled !== null) detectedCancelField = true;
          // Nếu dò được field hủy -> chỉ lấy đơn hủy; nếu chưa dò được -> tạm lấy tất cả (có ghi chú)
          if (cls.cancelled === false) continue;
          cancelledMap.set(String(tid), { label: cls.label, store_uid: su });
        }

        // Hóa đơn VAT
        const vatRes = await getAllPages('/api/v3/pos-cms/vat-invoice', base, creds, { results_per_page: 50 });
        const vats = vatRes.rows;
        for (const v of vats) { v.__store = su; invoiceRows.push(v); }

        perStore.push(su + ': sed=' + sed.length + '(trang ' + sedRes.pages + '/' + (sedRes.totalPages == null ? '?' : sedRes.totalPages) + ')' +
          ' · vat=' + vats.length + '(trang ' + vatRes.pages + '/' + (vatRes.totalPages == null ? '?' : vatRes.totalPages) + ')');
      }

      const isIssued = (v) => !!v.vat_invoice_number || v.is_sync_vat === 1 || v.is_sync_vat === '1';

      // (1) Hóa đơn DƯ = hóa đơn ĐÃ xuất mà tran_id nằm trong danh sách đơn hủy/sửa
      const overIssued = [];
      // (2) Đơn THIẾU hóa đơn = total_amount > 0 nhưng CHƯA xuất VAT
      const missing = [];
      let debugVatKeys = null;
      let cntIssued = 0, cntUnissued = 0, cntMoneyPos = 0;
      for (const v of invoiceRows) {
        if (isIssued(v)) cntIssued++; else cntUnissued++;
        if (Number(v.total_amount || 0) > 0) cntMoneyPos++;
        if (!debugVatKeys && v && typeof v === 'object') {
          debugVatKeys = 'vat-invoice keys: ' + Object.keys(v).filter((k) => k !== '__store').join(', ');
        }
        const tid = v && v.tran_id ? String(v.tran_id) : '';
        const issued = isIssued(v);

        if (tid && issued && cancelledMap.has(tid)) {
          const hit = cancelledMap.get(tid);
          overIssued.push({
            vat_invoice_number: v.vat_invoice_number || '(chưa có số)',
            tran_id: tid,
            vat_invoice_date: v.vat_invoice_date || null,
            total_amount: v.total_amount || 0,
            buyer: v.inv_buyerLegalName || v.inv_buyerDisplayName || '',
            order_status: hit.label + ((v.is_sync_vat === 1 || v.is_sync_vat === '1') ? ' · đã gửi thuế' : ''),
            store_uid: hit.store_uid,
          });
        }

        const total = Number(v.total_amount || 0);
        if (total > 0 && !issued) {
          missing.push({
            order_no: v.list_tran_no || v.tran_no || tid,
            tran_id: tid,
            total_amount: total,
            store_uid: v.__store || '',
            date: v.tran_date || v.create_time || v.vat_invoice_date || null,
          });
        }
      }

      let note = 'Cơ sở quét (' + storeUids.length + '):\n' + perStore.join('\n');
      note += '\nvat: đã xuất=' + cntIssued + ', chưa xuất=' + cntUnissued + ', có tiền(>0)=' + cntMoneyPos;
      if (debugSedKeys) note += '\n' + debugSedKeys;
      if (debugVatKeys) note += '\n' + debugVatKeys;
      if (!detectedCancelField && sedTotal > 0) {
        note += '\n⚠️ Chưa dò được field "đơn hủy" — đang tính CẢ đơn sửa lẫn hủy.';
      }

      await saveResult({
        time: Date.now(),
        start, end, rangeText,
        storesCount: storeUids.length,
        cancelledCount: cancelledMap.size,
        invoiceCount: invoiceRows.length,
        overIssued,
        missing,
        debugSedKeys: note,
      });
    } catch (e) {
      await saveResult({ error: String(e && e.message || e) });
    }
  }

  async function saveResult(result) {
    try { await chrome.storage.local.remove(IPOS_AUDIT.STORAGE_PROGRESS); } catch (e) {}
    try { await chrome.storage.local.set({ [IPOS_AUDIT.STORAGE_RESULT]: result }); } catch (e) {}
    render(result);
    try {
      chrome.runtime.sendMessage({
        action: 'auditDone',
        count: (result.overIssued || []).length,
        missing: (result.missing || []).length,
        error: result.error || null,
      });
    } catch (e) {}
    return result;
  }

  // ---- 5) Vẽ banner trên fabi + nút chạy lại ----
  function render(result) {
    iposRenderBanner(result, { where: 'fabi', onRun: runAudit });
  }

  async function init() {
    const s = await chrome.storage.local.get(IPOS_AUDIT.STORAGE_RESULT);
    render(s[IPOS_AUDIT.STORAGE_RESULT] || null);
    // Tự chạy sau khi có token (chờ capture.js bắt được)
    setTimeout(async () => {
      const c = await chrome.storage.local.get(IPOS_AUDIT.STORAGE_CREDS);
      if (c[IPOS_AUDIT.STORAGE_CREDS] && c[IPOS_AUDIT.STORAGE_CREDS].authorization) runAudit();
    }, 2500);
  }

  // Lệnh "chạy ngay" từ popup / tab invoice
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg && msg.action === 'runNow') {
      runAudit().then(() => sendResponse({ ok: true }));
      return true;
    }
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
