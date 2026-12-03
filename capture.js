// Chạy trong WORLD=MAIN của trang fabi.ipos.vn.
// Hook fetch + XHR để BẮT token (Authorization, access_token, fabi_type) và bộ uid
// (company_uid / brand_uid / store_uid) từ chính các request fabi gửi lên posapi.ipos.vn,
// rồi postMessage sang content script (isolated world) để lưu vào chrome.storage.
// Không gọi API, không sửa gì — chỉ đọc lén header/param của request có sẵn.
(function () {
  'use strict';
  const TAG = 'IPOS_CANCEL_AUDIT_CAPTURE';

  function send(creds) {
    try { window.postMessage({ __ipos_audit__: true, tag: TAG, creds }, '*'); } catch (e) {}
  }

  function fromHeaders(h) {
    // h có thể là Headers, mảng, hoặc object thường
    const out = {};
    try {
      if (!h) return out;
      if (typeof h.forEach === 'function' && !(Array.isArray(h))) {
        h.forEach((v, k) => { out[String(k).toLowerCase()] = v; });
      } else if (Array.isArray(h)) {
        for (const [k, v] of h) out[String(k).toLowerCase()] = v;
      } else {
        for (const k of Object.keys(h)) out[k.toLowerCase()] = h[k];
      }
    } catch (e) {}
    return out;
  }

  function uidsFromUrl(url) {
    const u = {};
    try {
      const q = new URL(url, location.href).searchParams;
      for (const k of ['company_uid', 'brand_uid', 'store_uid']) {
        const v = q.get(k);
        if (v) u[k] = v;
      }
    } catch (e) {}
    return u;
  }

  function maybeCapture(url, headerObj) {
    try {
      if (!/posapi\.ipos\.vn/.test(url)) return;
      const h = fromHeaders(headerObj);
      const creds = {};
      if (h['authorization']) creds.authorization = h['authorization'];
      if (h['access_token']) creds.access_token = h['access_token'];
      if (h['fabi_type']) creds.fabi_type = h['fabi_type'];
      if (h['x-client-timezone']) creds.timezone = h['x-client-timezone'];
      Object.assign(creds, uidsFromUrl(url));
      // chỉ gửi khi có ít nhất token
      if (creds.authorization || creds.access_token) send(creds);
    } catch (e) {}
  }

  // --- hook fetch ---
  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (input, init) {
      try {
        const url = (typeof input === 'string') ? input : (input && input.url) || '';
        let headers = (init && init.headers) || (input && input.headers) || null;
        maybeCapture(url, headers);
      } catch (e) {}
      return origFetch.apply(this, arguments);
    };
  }

  // --- hook XHR ---
  const XHR = window.XMLHttpRequest;
  if (XHR) {
    const open = XHR.prototype.open;
    const setRH = XHR.prototype.setRequestHeader;
    const send_ = XHR.prototype.send;
    XHR.prototype.open = function (method, url) {
      this.__ipos_url = url;
      this.__ipos_headers = {};
      return open.apply(this, arguments);
    };
    XHR.prototype.setRequestHeader = function (k, v) {
      try { this.__ipos_headers[String(k).toLowerCase()] = v; } catch (e) {}
      return setRH.apply(this, arguments);
    };
    XHR.prototype.send = function () {
      try { maybeCapture(this.__ipos_url || '', this.__ipos_headers || {}); } catch (e) {}
      return send_.apply(this, arguments);
    };
  }
})();
