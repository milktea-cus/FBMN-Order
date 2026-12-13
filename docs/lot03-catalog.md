
# LOT 03 — Catalog FBMN

- Hai dòng lớn NOTEBOOK (Tập Vở), STATIONERY (VPP); danh mục có code duy nhất. Catalog cũ chưa phân loại được giữ tương thích để migration không suy đoán lịch sử. Trước production chỉ mở danh mục đã đối soát và phân loại.
- Product chứa thông tin chung, Variant chứa chủ đề thật có SKU riêng. Ảnh đại diện và gallery ảnh được xác minh theo image origin đã cấu hình; tối đa 12 ảnh mỗi gallery, 80 ảnh gallery mỗi sản phẩm. LOT 04 hoàn thiện trình bày gallery/preview dọc.
- Tập Vở chỉ bán pack Thùng với SKU, số lượng quy đổi và giá thùng riêng. VPP bán lẻ theo cấu hình, hoặc pack được mở bán với giá độc lập. Giá 0 ở catalog phân loại là chưa có giá, không tự nhân giá lẻ. Backend kiểm tra lại trên mọi đơn; đổi giá/quy cách khi checkout bắt buộc khách xác nhận lại.
- Snapshot nhóm lớn và số lượng quy đổi được ghi lúc tạo dòng đơn, không cập nhật ngược lịch sử. Dữ liệu trước migration có nhóm UNKNOWN, quy cách chưa xác định. Báo cáo LINE dùng snapshot.
- Nhập file giá hiện hành tiếp tục dùng CSV UTF-8 (SKU, priceVnd). Import danh mục mới dùng CSV UTF-8 xuất từ Excel, không đọc trực tiếp .xlsx. Preview không ghi DB, apply phải khớp fingerprint và toàn batch atomic. Không tự tạo SKU/giá/quy cách hay ghi đè mã tồn tại.
- Header CSV theo đúng thứ tự:

```csv
line,groupCode,groupName,sku,name,unit,priceVnd,retailEnabled,active,theme,themeSku,themePriceVnd,themeActive,packSku,packUnit,unitsPerCarton,packPriceVnd,packActive,imageKey,galleryKeys,themeImageKey,themeGalleryKeys,description
```

Mỗi dòng chứa một sản phẩm đơn hoặc một chủ đề thực. Nếu nhiều chủ đề, lặp đúng thông tin nhóm/sản phẩm chung, mỗi chủ đề có SKU khác; để trống các cột theme nếu không có phân loại. themePriceVnd trống dùng giá chung. Cột bật/tắt dùng 1/0. Có pack thì điền đủ packSku, packUnit, unitsPerCarton, packPriceVnd, packActive; không có thì để trống toàn bộ. Gallery chứa image key JPEG đã upload, phân cách bằng |. Dùng số nguyên VND không dấu phân cách; tối đa 40 dòng/256 KB, 80 image key khác nhau. Không hỗ trợ xuống dòng trong ô. SKU hiện có cập nhật qua quản lý sản phẩm/nhập giá; không dùng catalog import để sửa dữ liệu cũ.

Không có dữ liệu thật, migration production hay release APK trong LOT 03.


## Giá hiển thị và đơn vị đặt hàng (13/12/2026)

- `showUnitPrice` là công tắc theo sản phẩm trong Admin, mặc định bật. Khi không bán lẻ, giá đơn vị gốc/chủ đề có thể hiển thị tham khảo. Đơn vị có thể đặt mua luôn có giá bán đối với khách đã duyệt xem giá. Giá gốc và giá quy cách độc lập, không tự nhân/chia.
- Tập Vở chỉ đặt thùng; VPP giữ quyền bán lẻ và quy cách hiện có. `unitPriceVnd`, `minUnitPriceVnd`, `maxUnitPriceVnd` là trường hiển thị riêng, không dùng cho checkout. Giá thùng hiển thị đúng một lần trên danh sách, đặt nhanh, nổi bật và chi tiết từng chủ đề. Khách chưa được duyệt giá và snapshot offline không nhận giá mới.
- Migration additive duy nhất thêm `products.showUnitPrice` mặc định true; không sửa giá, SKU, sản phẩm hoặc đơn cũ. Áp dụng qua rollout Order của Control sau backup xác minh; backend trước Admin/Customer/PWA.

Rollout an toàn: bản backend được test với cả hai schema đã pin và được promote trước DDL; trong giai đoạn trước migration chỉ đọc mặc định, không ghi mất thiết lập. Sau khi có cột mới, lưu công tắc bằng compare-and-set; form không đổi công tắc không gửi trường này. Nếu gián đoạn, tiếp tục chính bản tương thích hoặc bản sửa tiến tới cùng schema; không restore toàn DB từ backup để rollback deployment vì có thể mất đơn/ghi phát sinh sau backup.

Đọc giá, biến thể, quy cách và công tắc từ cùng snapshot DB. Nếu Admin gặp xung đột công tắc, chỉ tải lại thiết lập hiện hành và giữ các nội dung đang chỉnh. Không tự ghi đè hoặc tự gửi lại thao tác đổi công tắc.

Form Admin mới gửi phiên bản giá (hash giá gốc, giá từng biến thể và công tắc); thay đổi công tắc bắt buộc có phiên bản đó. Khi xung đột, tải lại giá/công tắc từ server và giữ các nội dung khác, yêu cầu người dùng kiểm tra rồi lưu. Không thay đổi schema hoặc giá thùng.
