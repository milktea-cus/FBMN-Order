// These specific capability denials follow successful identity checks.
// Other 401/403 replies must never supply a replacement credential.
bool sessionRenewalAllowed(int status, Object? code) =>
    status != 401 && (status != 403 || const {
      'price_approval_required', 'customer_push_relay_required', 'catalog_owner_required',
    }.contains(code));

class AuthFailure implements Exception {
  const AuthFailure(this.code, [this.status = 0, this.renewedToken]);
  final String code;
  final int status;

  // Only explicit authentication/account failures end the authenticated session.
  // Business permission errors (403), outages, rate limits and malformed replies do not.
  final String? renewedToken;
  bool get invalidSession => (status == 401 && code == 'unauthorized') ||
      (status == 403 && const {'wrong_role', 'account_unavailable', 'email_not_verified'}.contains(code)) ||
      (status == 409 && code == 'account_conflict');
  String get message => switch (code) {
    'browser_unsupported' => 'Trình duyệt chưa hỗ trợ phiên bảo mật. Vui lòng cập nhật Safari hoặc Chrome.',
    'invalid_npp_route' => 'Thông tin nhà phân phối không hợp lệ hoặc hết hạn.',
    'npp_route_unavailable' => 'Nhà phân phối chưa kích hoạt hoặc không còn khả dụng.',
    'not_configured' => 'Chưa cấu hình máy chủ FBMN.',
    'email_not_verified' => 'Vui lòng xác thực email bằng mã OTP.',
    'unauthorized' || 'auth_rejected' => 'Thông tin không hợp lệ hoặc phiên đã hết hạn.',
    'wrong_role' || 'forbidden' => 'Tài khoản không có quyền sử dụng ứng dụng này.',
    'account_unavailable' || 'account_conflict' => 'Tài khoản không khả dụng. Liên hệ quản trị.',
    'email_in_use' => 'Email đã thuộc tài khoản hoặc hồ sơ khác.',
    'activation_expired' => 'Yêu cầu kích hoạt đã hết hạn. Liên hệ quản trị để mở lại.',
    'customer_already_linked' => 'Khách đã có tài khoản. Tải lại hồ sơ.',
    'customer_changed' || 'customer_conflict' => 'Hồ sơ đã thay đổi hoặc yêu cầu bị trùng. Tải lại dữ liệu.',
    'price_approval_required' => 'Tài khoản đang chờ duyệt xem giá. Vui lòng liên hệ nhà phân phối.',
    'customer_push_relay_required' => 'Thông báo đẩy cho khách hàng chưa được kích hoạt.',
    'catalog_owner_required' => 'Chỉ chủ nhà phân phối được cập nhật ảnh danh mục.',
    'price_access_not_ready' => 'Chưa sẵn sàng quản lý quyền xem giá. Vui lòng thử lại.',
    'direct_sales_not_ready' => 'Chưa sẵn sàng bán hàng trực tiếp. Vui lòng thử lại.',
    'npp_paused' => 'Nhà phân phối đang tạm ngừng hoạt động. Vui lòng thử lại sau.',
    'staff_price_override' => 'Nhân viên chỉ được dùng giá bán do hệ thống xác định.',
    'staff_already_enrolled' => 'Nhân viên đã đăng ký thành công. Hãy khóa tài khoản trong danh sách nhân viên nếu cần.',
    'access_conflict' => 'Quyền hoặc phân công đã thay đổi. Vui lòng tải lại.',
    'try_later' => 'Thao tác quá nhiều. Hãy thử lại sau.',
    'invalid_field' || 'invalid_email' || 'invalid_otp' || 'invalid_coordinates' ||
      'invalid_sku' || 'invalid_group' || 'invalid_group_line' || 'invalid_group_code' || 'invalid_pack_unit' || 'invalid_variants' || 'invalid_image' => 'Kiểm tra lại thông tin nhập.',
    'category_icon_changed' => 'Icon danh mục đã thay đổi. Đóng và mở lại danh mục trước khi lưu.',
    'duplicate_group' => 'Tên danh mục đã tồn tại. Vui lòng chọn tên khác.',
    'duplicate_sku' || 'duplicate_variant' => 'Mã sản phẩm hoặc mã phân loại bị trùng.',
    'invalid_phone' => 'Nhập số điện thoại Việt Nam hợp lệ hoặc để trống.',
    'price_import_invalid' => 'Có mã không tìm thấy hoặc bị trùng. Chưa cập nhật giá.',
    'price_import_changed' => 'Dữ liệu giá đã thay đổi. Chọn lại file để kiểm tra.',
    'catalog_import_changed' || 'catalog_import_conflict' => 'Dữ liệu danh mục không khớp hoặc đã thay đổi. Kiểm tra lại file; chưa nhập dòng nào.',
    'invalid_sale_unit' => 'Tập Vở chỉ bán thùng; dùng SKU quy cách riêng.',
    'sku_immutable' || 'variant_identity_immutable' || 'disable_variant_instead' =>
      'Không đổi mã hoặc tên phân loại đã lưu. Hãy ngừng bán và tạo phân loại mới.',
    'pack_schema_unavailable' => 'Quy cách thùng chưa được triển khai dữ liệu. Các sản phẩm lẻ vẫn dùng bình thường.',
    'pack_edit_required' => 'Sửa SKU thùng trong mục Quy cách lẻ / thùng.',
    'pack_base_immutable' => 'Sản phẩm đã có SKU thùng. Kiểm tra liên kết trước khi đổi đơn vị, danh mục hoặc phân loại.',
    'pack_changed' => 'Quy cách hoặc giá đã thay đổi. Tải lại trước khi lưu.',
    'pack_in_use' => 'SKU đang bán hoặc đã được sử dụng. Không thể bỏ; chỉ được ngừng bán.',
    'pack_activation_pending' => 'Chưa mở bán thùng. Sẽ bật sau khi app khách sẵn sàng.',
    'pack_activation_unavailable' => 'Không thể mở bán thùng. Kiểm tra SKU lẻ, phân loại và danh mục đang kinh doanh.',
    'pack_price_required' => 'Giá SKU đang bán phải lớn hơn 0.',
    'invalid_pack_base' || 'invalid_pack_name' => 'Kiểm tra sản phẩm lẻ hoặc phân loại được liên kết.',
    'catalog_pack_limit' => 'Sản phẩm đã đạt giới hạn quy cách.',
    'image_unavailable' => 'Không thể tải hoặc kiểm tra ảnh. Hãy thử lại.',
    'cart_changed' => 'Giỏ hàng đã thay đổi. Vui lòng tải lại giỏ.',
    'cart_empty' => 'Giỏ hàng đang trống.',
    'cart_limit' || 'duplicate_cart_item' => 'Giỏ hàng vượt giới hạn số lượng hoặc số mặt hàng.',
    'product_unavailable' => 'Có sản phẩm hoặc phân loại đã ngừng bán. Hãy cập nhật giỏ.',
    'order_price_changed' => 'Giá hoặc quy cách đã thay đổi. Hãy kiểm tra dữ liệu mới và xác nhận lại.',
    'order_conflict' => 'Yêu cầu khác với thao tác đã lưu. Hãy kiểm tra đơn.',
    'order_changed' => 'Đơn đã thay đổi. Tải lại chi tiết trước khi xử lý.',
    'order_locked' || 'invalid_order_status' => 'Đơn không còn ở trạng thái cho phép thao tác này.',
    'invalid_order_item' || 'legacy_order' => 'Không thể sửa mặt hàng không có thông tin phân loại hợp lệ.',
    'device_conflict' => 'Thiết bị đang có đăng ký khác. Kiểm tra lại quyền thông báo.',
    'address_required' => 'Vui lòng chọn địa chỉ giao hàng hợp lệ.',
    'invoice_required' => 'Vui lòng bổ sung tên đơn vị và địa chỉ xuất hóa đơn.',
    'not_found' => 'Không tìm thấy dữ liệu hoặc sản phẩm đã ngừng bán.',
    'storage' => 'Không thể truy cập bộ nhớ bảo mật. Hãy thử lại.',
    'browser_session_exists' => 'Trình duyệt đang có phiên đăng nhập. Tải lại trang và đăng xuất trước khi đăng nhập lại.',
    'session_check' => 'Chưa xác nhận được phiên. Vui lòng thử lại.',
    'offline_cleanup_pending' => 'Chưa xác nhận xóa dữ liệu offline. Hãy bật bộ nhớ trang web và thử lại, hoặc xóa dữ liệu trang web trong trình duyệt.',
    'session_changed' => 'Phiên đã thay đổi. Vui lòng thử lại thao tác.',
    'data_changed' => 'Dữ liệu vừa thay đổi. Vui lòng tải lại.',
    'draft_claimed' => 'Nháp đã được khóa để chuyển giỏ. Kiểm tra giỏ online trước khi xóa nháp.',
    'draft_in_flight' => 'Tab khác đang chuyển nháp. Kiểm tra giỏ online rồi thử lại sau khi lượt chuyển kết thúc.',
    'catalog_search_limit' => 'Danh mục quá lớn để tìm nhanh. Vui lòng tải lại hoặc chọn danh mục.',
    _ => 'Không thể kết nối hoặc xử lý yêu cầu. Hãy thử lại.',
  };
}

String authMessage(Object error) =>
    error is AuthFailure ? error.message : const AuthFailure('storage').message;

bool validSessionToken(String token) => token.isNotEmpty && token.length <= 2048 &&
    RegExp(r'^[A-Za-z0-9._~%+=/-]+$').hasMatch(token);

class AuthReply {
  const AuthReply(this.data, {this.token});
  final Map<String, dynamic> data;
  final String? token;
}

typedef PriceAccess = (bool, int);

PriceAccess? priceAccessFrom(Map data) {
  if (!data.containsKey('canViewPrice') && !data.containsKey('priceAccessRevision')) return null;
  final enabled = data['canViewPrice'], revision = data['priceAccessRevision'];
  if (enabled is! bool || revision is! int || revision < 0 || revision > 2147483647) {
    throw const AuthFailure('invalid_response');
  }
  return (enabled, revision);
}

class AuthAccount {
  const AuthAccount({required this.id, required this.email, required this.role, this.priceAccess, this.adminRole});
  final PriceAccess? priceAccess;
  final String? adminRole;
  bool get isStaff => adminRole == 'STAFF';
  final String id;
  final String email;
  final String role;

  factory AuthAccount.fromReply(AuthReply reply) {
    final user = reply.data['user'];
    if (user is! Map || user['id'] is! String || user['email'] is! String ||
        !['ADMIN', 'CUSTOMER'].contains(user['role'])) {
      throw const AuthFailure('invalid_response');
    }
    final grant = user['adminRole'];
    if (grant != null && (user['role'] != 'ADMIN' || !['OWNER', 'STAFF'].contains(grant))) {
      throw const AuthFailure('invalid_response');
    }
    return AuthAccount(id: user['id'] as String, email: user['email'] as String,
        role: user['role'] as String, priceAccess: priceAccessFrom(user), adminRole: grant as String?);
  }
}

abstract interface class AuthApi {
  Future<AuthReply> call(String path, {String method = 'GET',
      Map<String, Object?>? body, String? token});
}

abstract interface class SessionStore {
  Future<String?> read();
  Future<void> write(String token);
  Future<void> clear();
}


// These are local sign-in handles, NOT session tokens. A new login gets a
// different noncredential generation, which is stable across cookie renewal.
const browserRestoreHandle = 'web-restore';
String? browserAccountId(String handle) {
  final match = RegExp(
    r'^web\.([A-Za-z0-9_-]{1,100})\.[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
  ).firstMatch(handle);
  return match?.group(0) == handle ? match?.group(1) : null;
}

abstract interface class BrowserSessionStore implements SessionStore {
  String? get pendingLogout;
  Future<void> beginLogout(String handle);
  // A verified explicit clear may leave an inaccessible old-generation marker.
  // Automatic recovery still requires readable and removable durable intents.
  Future<void> finishLogout({bool allowUnavailable = false});
}

final _catalogMediaKey = RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:jpg|png)$');
bool validCatalogMediaKey(Object? key) => key is String && _catalogMediaKey.firstMatch(key)?.group(0) == key;
