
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
