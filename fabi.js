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

  // Gọi posapi QUA background service worker (có host_permissions -> không dính CORS).
  function bgApiGet(url, headers) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage({ action: 'apiGet', url: url, headers: headers }, (resp) => {
          if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
          if (!resp) return reject(new Error('Không nhận được phản hồi từ background'));
          resolve(resp);
        });
      } catch (e) { reject(e); }
    });
  }

  async function getJson(path, params, creds) {
    const u = new URL('https://posapi.ipos.vn' + path);
    for (const k of Object.keys(params)) u.searchParams.set(k, params[k]);
    const url = u.toString();
    const headers = apiHeaders(creds);
    const TRIES = 3;
    let lastErr = null;
    for (let attempt = 1; attempt <= TRIES; attempt++) {
      let resp;
      try {
        resp = await bgApiGet(url, headers);
      } catch (e) {
        lastErr = e;
        if (attempt < TRIES) { await new Promise((r) => setTimeout(r, 600 * attempt)); continue; }
        throw lastErr;
      }
      if (resp.ok) {
        try { return JSON.parse(resp.body || 'null'); }
        catch (e) { throw new Error('JSON lỗi @ ' + path); }
      }
      // status 0 = lỗi mạng ở background (Failed to fetch...) -> thử lại
      if (!resp.status) {
        lastErr = new Error((resp.error || 'Failed to fetch') + ' @ ' + path);
        if (attempt < TRIES) { await new Promise((r) => setTimeout(r, 600 * attempt)); continue; }
        throw lastErr;
      }
      const body = (resp.body || '').slice(0, 160).replace(/\s+/g, ' ').trim();
      lastErr = new Error('HTTP ' + resp.status + ' @ ' + path + (body ? ' — ' + body : ''));
      // 5xx/429 tạm thời -> thử lại; 4xx cố định -> ném luôn
      if ((resp.status >= 500 || resp.status === 429) && attempt < TRIES) {
        await new Promise((r) => setTimeout(r, 600 * attempt));
        continue;
      }
      throw lastErr;
    }
    throw lastErr;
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
    // Field chuẩn: sale-edit-delete trả `status` = 'DELETE' (hủy) hoặc 'EDIT' (sửa). (xác nhận 03/12/2026)
    const st = (row.status == null ? '' : String(row.status)).toUpperCase();
    if (st === 'DELETE' || st === 'CANCEL' || st === 'VOID') return { cancelled: true, label: st };
    if (st === 'EDIT' || st === 'UPDATE' || st === 'CHANGE') return { cancelled: false, label: st };

    // Fallback heuristic (phòng khi iPOS đổi tên/giá trị field)
    for (const k of ['is_delete', 'is_deleted', 'is_cancel', 'is_cancelled', 'deleted', 'cancelled']) {
      if (row[k] === 1 || row[k] === true || row[k] === '1') return { cancelled: true, label: k };
    }
    for (const k of ['type', 'edit_type', 'action', 'action_type', 'status', 'tran_status', 'edit_delete_type', 'change_type']) {
      const v = row[k];
      if (typeof v !== 'string') continue;
      if (RE_CANCEL.test(v)) return { cancelled: true, label: k + '=' + v };
      if (RE_EDIT.test(v)) return { cancelled: false, label: k + '=' + v };
    }
    return { cancelled: null, label: '' };
  }

  // Lấy danh sách cửa hàng thật từ API (hết lo sót cơ sở). Lọc bỏ cơ sở test.
  async function getStores(creds) {
    const r = await getJson('/api/mdata/v1/stores', {
      company_uid: creds.company_uid, brand_uid: creds.brand_uid, skip_limit: 'true',
    }, creds);
    const list = (r && r.data) || [];
    return list
      .map((s) => ({ uid: s.uid || s.id || s.store_uid, name: s.name || s.store_name || '' }))
      .filter((s) => s.uid && !/test|kh[oô]ng c[oó] th[aậ]t|ko c[oó] th[aậ]t/i.test(s.name));
  }

  // ---- 4) Đối soát ----
  async function runAudit() {
    const store = await chrome.storage.local.get([IPOS_AUDIT.STORAGE_CREDS, IPOS_AUDIT.STORAGE_STORES, IPOS_AUDIT.STORAGE_RANGE]);
    const creds = store[IPOS_AUDIT.STORAGE_CREDS];
    const accStores = store[IPOS_AUDIT.STORAGE_STORES] || {};
    const override = store[IPOS_AUDIT.STORAGE_RANGE];
    // Ngày tùy chọn chỉ dùng 1 LẦN: xóa ngay để các lần tự chạy sau (mở lại tab fabi,
    // alarm nền...) quay về khoảng mặc định theo ngày hiện tại, không "nhớ" ngày đã test.
    if (override) { try { await chrome.storage.local.remove(IPOS_AUDIT.STORAGE_RANGE); } catch (e) {} }
    if (!creds || !creds.authorization) {
      return saveResult({ error: 'Chưa bắt được token fabi. Hãy mở một báo cáo bất kỳ trên fabi rồi chạy lại.' });
    }
    if (!creds.company_uid || !creds.brand_uid) {
      return saveResult({ error: 'Chưa có company_uid/brand_uid. Mở một báo cáo bất kỳ trên fabi rồi chạy lại.' });
    }

    const range = (override && iposRangeFromStart(override.startYmd, override.following)) || iposAuditDefaultRange();
    const { start, end } = range;
    const rangeText = iposFmtDay(start) + ' → ' + iposFmtDay(end);

    iposStartLoading();

    try {
      // Danh sách cửa hàng: ưu tiên API; lỗi thì dùng cái đã gom được
      let storeList = [];
      try { storeList = await getStores(creds); } catch (e) {}
      if (storeList.length === 0) {
        storeList = Object.keys(accStores).map((u) => ({ uid: u, name: u }));
      }
      if (storeList.length === 0) {
        return saveResult({ error: 'Không lấy được danh sách cửa hàng. Mở một báo cáo trên fabi rồi chạy lại.' });
      }
      const storeName = {};
      for (const s of storeList) storeName[s.uid] = s.name;

      const cancelledMap = new Map();   // tran_id -> {label, store_uid}
      const overIssued = [];
      const missing = [];
      let sedTotal = 0, issuedTotal = 0, notSyncTotal = 0;
      let debugSedKeys = null, debugNsvKeys = null, detectedCancelField = false;
      const perStore = [];
      const warnings = [];              // lỗi theo từng cửa hàng/endpoint (không làm hỏng cả run)

      for (let si = 0; si < storeList.length; si++) {
        const su = storeList[si].uid;
        const sName = (storeName[su] || su);
        iposShowProgress(si + 1, storeList.length);
        try { await chrome.storage.local.set({ [IPOS_AUDIT.STORAGE_PROGRESS]: { done: si + 1, total: storeList.length, ts: Date.now() } }); } catch (e) {}
        const base = { company_uid: creds.company_uid, brand_uid: creds.brand_uid, store_uid: su, start_date: start, end_date: end };
        let sedN = '?', vatN = '?', nsvN = '?';

        // (a) Đơn sửa/hủy -> tập tran_id hủy
        try {
          const sedRes = await getAllPages('/api/v3/pos-cms/report/sale-edit-delete', base, creds, { store_open_at: 0 });
          sedTotal += sedRes.rows.length;
          sedN = sedRes.rows.length;
          for (const row of sedRes.rows) {
            if (!debugSedKeys && row && typeof row === 'object') debugSedKeys = 'sale-edit-delete keys: ' + Object.keys(row).join(', ');
            const tid = row && row.tran_id;
            if (!tid) continue;
            const cls = classifyOrder(row);
            if (cls.cancelled !== null) detectedCancelField = true;
            if (cls.cancelled === false) continue;
            cancelledMap.set(String(tid), { label: cls.label, store_uid: su });
          }
        } catch (e) {
          warnings.push(sName + ' · sửa/hủy: ' + String(e && e.message || e));
        }

        // (b) Hóa đơn VAT ĐÃ xuất -> để dò hóa đơn DƯ (đơn hủy mà vẫn có HĐ)
        try {
          const vatRes = await getAllPages('/api/v3/pos-cms/vat-invoice', base, creds, { results_per_page: 50 });
          issuedTotal += vatRes.rows.length;
          vatN = vatRes.rows.length;
          for (const v of vatRes.rows) {
            const tid = v && v.tran_id ? String(v.tran_id) : '';
            if (tid && cancelledMap.has(tid)) {
              const hit = cancelledMap.get(tid);
              overIssued.push({
                vat_invoice_number: v.vat_invoice_number || '(chưa có số)',
                tran_id: tid,
                vat_invoice_date: v.vat_invoice_date || null,
                total_amount: v.total_amount || 0,
                buyer: v.inv_buyerLegalName || v.inv_buyerDisplayName || '',
                order_status: /delete|cancel|void/i.test(hit.label || '') ? 'Đã hủy' : (hit.label || ''),
                store_name: sName,
              });
            }
          }
        } catch (e) {
          warnings.push(sName + ' · HĐ đã xuất: ' + String(e && e.message || e));
        }

        // (c) Đơn CHƯA xuất VAT, total>0 -> hóa đơn THIẾU
        try {
          const nsvRes = await getAllPages('/api/v3/pos-client/sale-not-sync-vat', base, creds, { results_per_page: 50 });
          nsvN = nsvRes.rows.length;
          for (const o of nsvRes.rows) {
            if (!debugNsvKeys && o && typeof o === 'object') debugNsvKeys = 'sale-not-sync-vat keys: ' + Object.keys(o).join(', ');
            notSyncTotal++;
            const total = Number(o.total_amount || 0);
            if (total > 0) {
              missing.push({
                order_no: o.foodbook_order_id || o.tran_no || o.tran_id || '',
                tran_id: o.tran_id || '',
                total_amount: total,
                store_name: sName,
                date: o.tran_date || o.start_date || o.created_at || null,
              });
            }
          }
        } catch (e) {
          warnings.push(sName + ' · chưa xuất VAT: ' + String(e && e.message || e));
        }

        perStore.push(sName.slice(0, 24) + ': sửa/hủy=' + sedN + ' · HĐ đã xuất=' + vatN + ' · chưa xuất=' + nsvN);
      }

      // Toàn bộ cửa hàng đều lỗi ở MỌI endpoint -> coi như hỏng thật sự
      if (warnings.length >= storeList.length * 3) {
        return saveResult({ error: (warnings[0] || 'Không gọi được API') + (storeList.length > 1 ? ' (và các cơ sở khác)' : '') });
      }

      let note = 'Cơ sở quét (' + storeList.length + '):\n' + perStore.join('\n');
      note += '\nTổng: sửa/hủy=' + sedTotal + ' · HĐ đã xuất=' + issuedTotal + ' · chưa xuất=' + notSyncTotal;
      if (debugSedKeys) note += '\n' + debugSedKeys;
      if (debugNsvKeys) note += '\n' + debugNsvKeys;
      if (!detectedCancelField && sedTotal > 0) note += '\n⚠️ Chưa dò được field "đơn hủy" — đang tính CẢ đơn sửa lẫn hủy.';
      if (warnings.length) note += '\n⚠️ Lỗi một phần (' + warnings.length + '):\n' + warnings.join('\n');

      await saveResult({
        time: Date.now(),
        start, end, rangeText,
        storesCount: storeList.length,
        cancelledCount: cancelledMap.size,
        invoiceCount: issuedTotal,
        overIssued,
        missing,
        warnings,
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
    const last = s[IPOS_AUDIT.STORAGE_RESULT];
    // Lúc mở: KHÔNG hiện lại lỗi cũ còn lưu (sẽ tự chạy lại ngay); chỉ hiện kết quả tốt.
    render(last && !last.error ? last : null);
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
