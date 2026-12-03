# Đối soát đơn hủy Fabi vs hóa đơn VAT

Extension Chrome (Manifest V3) tìm các **đơn đã hủy trên fabi.ipos.vn mà vẫn còn hóa đơn VAT đã xuất** — tức bị **xuất dư** hóa đơn (hay gặp với đơn ShopeeFood hủy sau khi hóa đơn đã gửi cơ quan thuế).

Kết quả hiển thị thành một banner ngay trên đầu trang **invoice.ipos.vn** và **fabi.ipos.vn**, kèm thông báo desktop khi phát hiện hóa đơn dư.

## Nguyên lý

- Trang `invoice.ipos.vn` là hệ thống riêng (ASP.NET), không dùng chung token với Fabi. Vì vậy extension **bắt token Fabi ngay trong tab fabi.ipos.vn** — không cần nhập tay, không lưu token nào trong mã nguồn.
- Đối soát chạy **trong tab fabi** (đúng token + Referer, tránh lỗi CORS), rồi lưu kết quả để tab `invoice.ipos.vn` đọc và vẽ banner.
- Hai nguồn dữ liệu (gọi tới `posapi.ipos.vn`):
  - `GET /api/v3/pos-cms/report/sale-edit-delete` — đơn bị sửa/hủy.
  - `GET /api/v3/pos-cms/vat-invoice` — hóa đơn VAT đã xuất.
- **Khớp theo `tran_id`.** Hóa đơn dư = hóa đơn đã xuất (có số hóa đơn / `is_sync_vat = 1`) mà `tran_id` nằm trong danh sách đơn hủy.
- Mặc định quét **2 ngày** (00:00 hôm qua → 23:59 hôm nay, giờ +7) để bắt cả các đơn xử lý sau nửa đêm.

## Cài đặt

1. Mở `chrome://extensions`, bật **Developer mode**.
2. **Load unpacked** → chọn thư mục này.
3. Mở **fabi.ipos.vn**, đăng nhập, vào một báo cáo của từng cơ sở một lần (để extension ghi nhớ `store_uid`).
4. Banner tự hiện; hoặc bấm icon extension → **Chạy đối soát ngay**.

## Quyền sử dụng

- `storage` — lưu token bắt được, danh sách cơ sở, kết quả đối soát (chỉ trong máy).
- `tabs` — chuyển lệnh "chạy lại" từ tab invoice sang tab fabi.
- `notifications` — báo desktop khi có hóa đơn dư.
- `host_permissions`: `fabi.ipos.vn`, `posapi.ipos.vn`, `invoice.ipos.vn`.

Không gửi dữ liệu ra ngoài; mọi thứ chạy cục bộ trong trình duyệt.

## Bảo mật

- Mã nguồn **không chứa** token, mật khẩu hay khóa nào — token được bắt lúc chạy từ chính request của Fabi.
- Các file `sample_*.json` (response mẫu, có thể chứa tên/MST khách hàng) đã được `.gitignore`.

## Cấu trúc

| File | Vai trò |
|---|---|
| `capture.js` | Chạy ở `world: MAIN` trên fabi, hook `fetch`/XHR để bắt token + `store_uid`. |
| `fabi.js` | Nhận token, chạy đối soát trong tab fabi, lưu kết quả, vẽ banner. |
| `invoice.js` | Đọc kết quả, vẽ banner trên invoice.ipos.vn. |
| `common.js` | Hằng số, khoảng ngày, hàm vẽ banner dùng chung. |
| `background.js` | Chuyển lệnh "chạy lại" sang tab fabi, bắn thông báo desktop. |
| `popup.html` / `popup.js` | Popup trạng thái + nút chạy. |
