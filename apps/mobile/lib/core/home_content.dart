import 'dart:convert';
import 'auth_api.dart';
import 'catalog_images.dart';
import 'catalog_packs.dart';

typedef HomeMap = Map<String, dynamic>;
const homeKinds = ['hero', 'promotions', 'featuredProducts', 'featuredCategories', 'popup'];
const homeTitles = {
  'hero': 'Banner trang chủ',
  'promotions': 'Khuyến mãi',
  'featuredProducts': 'Sản phẩm nổi bật',
  'featuredCategories': 'Danh mục nổi bật',
  'popup': 'Popup nổi bật',
};
const homeLists = {
  'hero': 'banners',
  'promotions': 'promotions',
  'popup': 'popups',
};
const homeLimits = {'hero': 12, 'promotions': 20, 'popup': 8};

String homeError(Object error) {
  if (error is FormatException) return error.message;
  if (error is AuthFailure) {
    return switch (error.code) {
      'home_revision_conflict' => 'Nội dung đã thay đổi trên máy chủ. Tải lại trước khi lưu hoặc xuất bản.',
      'invalid_home_content' => 'Cấu hình trang chủ không hợp lệ. Kiểm tra nội dung, lịch và CTA.',
      'too_many_home_images' => 'Trang chủ chỉ được dùng tối đa 100 ảnh khác nhau.',
      'invalid_home_catalog_reference' => 'Có sản phẩm hoặc danh mục không còn tồn tại. Kiểm tra lại lựa chọn.',
      'invalid_response' => 'Không đọc được nội dung từ máy chủ. Không ghi đè cấu hình.',
      'body_too_large' => 'Nội dung vượt giới hạn dung lượng.',
      _ => error.message,
    };
  }
  return 'Không thể xử lý nội dung. Vui lòng thử lại.';
}

Never _invalid(String message) => throw FormatException(message);
HomeMap _map(Object? value) {
  if (value is! HomeMap) return _invalid('Cấu hình không hợp lệ.');
  return value;
}
List _list(Object? value, int max) {
  if (value is! List || value.length > max) return _invalid('Vượt giới hạn số mục.');
  return value;
}
String _text(Object? value, int max, {int min = 1}) {
  if (value is! String || value.trim().length < min || value.trim().length > max) {
    return _invalid('Kiểm tra độ dài và các nội dung bắt buộc.');
  }
  return value.trim();
}
bool _bool(Object? value) => value is bool ? value : _invalid('Thiếu trạng thái bật/tắt.');
int _integer(Object? value, int min, int max) =>
  value is int && value >= min && value <= max ? value : _invalid('Giá trị phải từ $min đến $max.');
String _id(Object? value) {
  if (value is! String || RegExp(r'^[A-Za-z0-9_-]{1,100}$').firstMatch(value)?.group(0) != value) {
    return _invalid('Mã nội dung không hợp lệ.');
  }
  return value;
}
String _image(Object? value, {bool popup = false}) =>
  CatalogImages.valid(value) && (popup || (value as String).endsWith('.jpg'))
    ? value as String : _invalid('Chọn ảnh hợp lệ trước khi lưu.');

/// The customer projection preserves a text fallback for older clients.
/// Only the new client resolves the optional transparent artwork reference.
HomeMap _customerPopup(Object? value) {
  final map = _map(value);
  if (!map.containsKey('transparentImageKey')) return _item(map, 'popup');
  final key = map['transparentImageKey'];
  if (map['imageKey'] != null || !CatalogImages.valid(key) || !(key as String).endsWith('.png')) {
    return _invalid('Ảnh popup không hợp lệ.');
  }
  return _item({...map, 'imageKey': key}, 'popup');
}
String? _utc(Object? value) {
  if (value == null) return null;
  if (value is! String || !RegExp(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$').hasMatch(value)) {
    return _invalid('Lịch không hợp lệ.');
  }
  final date = DateTime.tryParse(value);
  final expected = value.contains('.') ? value : value.replaceFirst('Z', '.000Z');
  if (date == null || date.toUtc().toIso8601String() != expected) return _invalid('Lịch không hợp lệ.');
  return expected;
}
List<T> _unique<T>(List<T> values, String Function(T) key) {
  if (values.map(key).toSet().length != values.length) return _invalid('Có mục trùng lặp.');
  return values;
}
HomeMap _action(Object? value) {
  final map = _map(value);
  final type = map['type'];
  if (type == 'none') return {'type': 'none'};
  if (!const ['product', 'category', 'promotion'].contains(type)) return _invalid('Đích CTA không hợp lệ.');
  return {'type': type, 'targetId': _id(map['targetId'])};
}
HomeMap _item(Object? value, String kind) {
  final m = _map(value);
  final start = _utc(m['startAt']), end = _utc(m['endAt']);
  if (start != null && end != null && start.compareTo(end) >= 0) {
    return _invalid('Thời điểm kết thúc phải sau thời điểm bắt đầu.');
  }
  final item = <String, dynamic>{
    'id': _id(m['id']), 'title': _text(m['title'], 120, min: kind == 'hero' ? 0 : 1),
    'enabled': _bool(m['enabled']), 'startAt': start, 'endAt': end,
    'imageKey': kind == 'popup' && m['imageKey'] == null ? null : _image(m['imageKey'], popup: kind == 'popup'),
  };
  if (kind == 'promotions') {
    item['album'] = _unique(_list(m['album'], 10).map(_image).toList(), (v) => v);
    item['description'] = _text(m['description'], 4000);
  } else {
    final action = _action(m['action']);
    item['action'] = action;
    if (kind == 'popup') {
      final description = _text(m['description'], 2000, min: 0);
      final label = _text(m['buttonLabel'], 80, min: 0);
      if (item['imageKey'] == null && description.isEmpty) return _invalid('Popup cần ảnh hoặc nội dung.');
      if ((action['type'] == 'none') != label.isEmpty) return _invalid('CTA cần cả tên nút và đích mở.');
      item.addAll({'description': description, 'buttonLabel': label,
        'cooldownSeconds': _integer(m['cooldownSeconds'], 60, 2592000)});
    }
  }
  return item;
}

/// A normalized, editable document. No seed content or unrecognized keys
/// reach the write API. Keep server revision separate from local edits.
class HomeDraft {
  HomeDraft._(this.blocks, this.heroSlideSeconds, this.popupSlideSeconds, this.banners, this.promotions,
    this.popups, this.featuredProductIds, this.featuredCategoryIds);
  final List<HomeMap> blocks, banners, promotions, popups;
  int heroSlideSeconds, popupSlideSeconds;
  final List<String> featuredProductIds, featuredCategoryIds;

  factory HomeDraft.empty() => HomeDraft._(
    [for (final kind in homeKinds) {'kind': kind, 'enabled': false}], 5, 5, [], [], [], [], []);

  factory HomeDraft.fromJson(Object? value) {
    final m = _map(value);
    final blocks = _unique(_list(m['blocks'], 5).map((value) {
      final b = _map(value);
      final kind = b['kind'];
      if (!homeKinds.contains(kind)) return _invalid('Khối trang chủ không hợp lệ.');
      return <String, dynamic>{'kind': kind, 'enabled': _bool(b['enabled'])};
    }).toList(), (v) => v['kind'] as String);
    if (blocks.length != homeKinds.length) return _invalid('Thiếu khối trang chủ.');
    List<HomeMap> items(String kind) => _unique(
      _list(m[homeLists[kind]], homeLimits[kind]!).map((v) => _item(v, kind)).toList(), (v) => v['id'] as String);
    List<String> ids(String key) => _unique(_list(m[key], 30).map(_id).toList(), (v) => v);
    final result = HomeDraft._(blocks, _integer(m['heroSlideSeconds'], 2, 60),
      m.containsKey('popupSlideSeconds') ? _integer(m['popupSlideSeconds'], 2, 60) : 5,
      items('hero'), items('promotions'), items('popup'), ids('featuredProductIds'), ids('featuredCategoryIds'));
    final promotions = result.promotions.map((v) => v['id']).toSet();
    for (final item in [...result.banners, ...result.popups]) {
      final action = _map(item['action']);
      if (action['type'] == 'promotion' && !promotions.contains(action['targetId'])) {
        return _invalid('Có CTA trỏ tới khuyến mãi đã xóa.');
      }
    }
    final images = <Object?>{
      for (final b in result.banners) b['imageKey'],
      for (final p in result.promotions) ...[p['imageKey'], ...(p['album'] as List)],
      for (final p in result.popups) if (p['imageKey'] != null) p['imageKey'],
    };
    if (images.length > 100) return _invalid('Tối đa 100 ảnh khác nhau.');
    return result;
  }
  HomeMap toJson() => {'blocks': blocks, 'heroSlideSeconds': heroSlideSeconds,
    'popupSlideSeconds': popupSlideSeconds,
    'banners': banners, 'promotions': promotions, 'popups': popups,
    'featuredProductIds': featuredProductIds, 'featuredCategoryIds': featuredCategoryIds};
  HomeDraft copy() => HomeDraft.fromJson(toJson());
  bool same(HomeDraft? other) => other != null && jsonEncode(toJson()) == jsonEncode(other.toJson());
  List<HomeMap> items(String kind) => switch (kind) {
    'hero' => banners, 'promotions' => promotions, 'popup' => popups,
    _ => throw ArgumentError.value(kind),
  };
  List<String> featured(String kind) => kind == 'featuredProducts' ? featuredProductIds : featuredCategoryIds;
  bool enabled(String kind) => blocks.firstWhere((b) => b['kind'] == kind)['enabled'] as bool;
  int count(String kind) => homeLists.containsKey(kind) ? items(kind).length : featured(kind).length;
  void deleteItem(String kind, int index) {
    final id = items(kind)[index]['id'];
    items(kind).removeAt(index);
    if (kind != 'promotions') return;
    // Removing a promotion also removes its inbound CTA references.
    for (final item in [...banners, ...popups]) {
      final action = _map(item['action']);
      if (action['type'] == 'promotion' && action['targetId'] == id) {
        item['action'] = {'type': 'none'};
        if (item.containsKey('buttonLabel')) item['buttonLabel'] = '';
      }
    }
  }
}

void moveHomeItem<T>(List<T> items, int from, int to) {
  if (from < 0 || from >= items.length || to < 0 || to >= items.length || from == to) return;
  items.insert(to, items.removeAt(from));
}

/// Store UTC and display fixed Vietnam time regardless of the phone timezone.
String homeVietnamTime(String? utc) {
  if (utc == null) return '';
  final local = DateTime.parse(utc).toUtc().add(const Duration(hours: 7));
  final iso = local.toIso8601String();
  return iso.replaceFirst('T', ' ').replaceFirst(RegExp(r'(?::00\.000|\.000)Z$'), '').replaceFirst('Z', '');
}
String? homeParseVietnamTime(String input) {
  final value = input.trim();
  if (value.isEmpty) return null;
  if (!RegExp(r'^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(?::\d{2}(?:\.\d{3})?)?$').hasMatch(value)) {
    return _invalid('Nhập lịch theo dạng yyyy-MM-dd HH:mm (giờ Việt Nam).');
  }
  var iso = value.replaceFirst(' ', 'T');
  if (iso.length == 16) iso += ':00';
  if (!iso.contains('.')) iso += '.000';
  final local = _utc('${iso}Z')!;
  final result = DateTime.parse(local).subtract(const Duration(hours: 7)).toIso8601String();
  return _utc(result);
}

class HomeAdminState {
  const HomeAdminState(this.revision, this.draft, this.publishedRevision, this.published);
  final int revision;
  final HomeDraft draft;
  final int? publishedRevision;
  final HomeDraft? published;
  factory HomeAdminState.fromReply(HomeMap m) {
    final revision = _integer(m['revision'], 0, 2147483647);
    final publishedRevision = m['publishedRevision'] == null ? null : _integer(m['publishedRevision'], 1, revision);
    final published = m['published'] == null ? null : HomeDraft.fromJson(m['published']);
    if ((publishedRevision == null) != (published == null)) return _invalid('Trạng thái xuất bản không hợp lệ.');
    return HomeAdminState(revision, HomeDraft.fromJson(m['draft']), publishedRevision, published);
  }
}

class HomeAdminClient {
  const HomeAdminClient(this.api, this.token);
  final AuthApi api;
  final String token;
  static const path = '/api/v1/admin/settings/home';

  Future<HomeAdminState> load() async =>
    HomeAdminState.fromReply((await api.call(path, token: token)).data);

  Future<HomeAdminState> save(HomeAdminState previous, HomeDraft draft) async {
    final normalized = HomeDraft.fromJson(draft.toJson());
    final body = {'revision': previous.revision, 'content': normalized.toJson()};
    if (utf8.encode(jsonEncode(body)).length > 512 * 1024) return _invalid('Nội dung vượt 512 KiB.');
    final response = (await api.call(path, method: 'PUT', body: body, token: token)).data;
    final revision = _integer(response['revision'], 1, 2147483647);
    if (revision != previous.revision + 1) return _invalid('Phản hồi lưu nháp không hợp lệ. Tải lại.');
    return HomeAdminState(revision, HomeDraft.fromJson(response['draft']), previous.publishedRevision, previous.published);
  }

  Future<HomeAdminState> publish(HomeAdminState previous, {required bool clear}) async {
    final result = (await api.call('$path/${clear ? 'unpublish' : 'publish'}', method: 'POST',
      body: {'revision': previous.revision}, token: token)).data;
    final revision = _integer(result['revision'], 1, 2147483647);
    if (revision != previous.revision + 1 ||
        (clear ? result['publishedRevision'] != null || result['published'] != null
          : result['publishedRevision'] != revision || result['published'] == null)) {
      return _invalid('Phản hồi xuất bản không hợp lệ. Tải lại.');
    }
    final published = clear ? null : HomeDraft.fromJson(result['published']);
    if (!clear && !previous.draft.same(published)) return _invalid('Bản đã xuất bản không khớp với nháp. Tải lại.');
    return HomeAdminState(revision, previous.draft, clear ? null : revision, published);
  }
}


/// Server projection contains only published, currently eligible content.
class CustomerHomeSnapshot {
  CustomerHomeSnapshot._(this.serverTime, this.nextChangeAt, this.refreshAfter, this.blocks,
    this.slideSeconds, this.popupSlideSeconds, this.banners, this.promotions, this.products, this.categories, this.popups);
  final DateTime serverTime;
  final DateTime? nextChangeAt;
  final Duration refreshAfter;
  final List<String> blocks;
  final int slideSeconds, popupSlideSeconds;
  final List<HomeMap> banners, promotions, products, categories, popups;
  HomeMap? get popup => popups.isEmpty ? null : popups.first;

  factory CustomerHomeSnapshot.fromJson(HomeMap m) {
    final serverTime = DateTime.parse(_utc(m['serverTime']) ?? _invalid('Thiếu giờ máy chủ.'));
    final blocks = _unique(_list(m['blocks'], 5).map((v) {
      if (!homeKinds.contains(v)) return _invalid('Khối không hợp lệ.');
      return v as String;
    }).toList(), (v) => v);
    List<HomeMap> content(String kind) => _unique(
      _list(m[homeLists[kind]], homeLimits[kind]!).map((v) => kind == 'popup' ? _customerPopup(v) : _item(v, kind)).toList(),
      (v) => v['id'] as String);
    final banners = content('hero'), promotions = content('promotions');
    final popup = m['popup'] == null ? null : _customerPopup(m['popup']);
    final popups = m.containsKey('popups') ? content('popup') : <HomeMap>[?popup];
    if (m.containsKey('popups') &&
        (popups.isEmpty ? popup != null : popup == null || jsonEncode(popup) != jsonEncode(popups.first))) {
      return _invalid('Danh sách popup không đồng nhất.');
    }
    List<HomeMap> catalog(String key, bool product) => _unique(_list(m[key], 30).map((v) {
      final item = _map(v);
      if (item['active'] != true) return _invalid('Mục nổi bật không hợp lệ.');
      final result = <String, dynamic>{'id': _id(item['id']), 'name': _text(item['name'], 160)};
      if (!product) {
        if(item.containsKey('iconKey'))result['iconKey']=CatalogImages.valid(item['iconKey'])?item['iconKey']:null;
        if(const ['NOTEBOOK','STATIONERY'].contains(item['line']))result['line']=item['line'];
      }
      if (product) {
        final hidden = m['canViewPrice']==false;
        if(hidden&&(item['minPriceVnd']!=null||item['maxPriceVnd']!=null||item['minUnitPriceVnd']!=null||item['maxUnitPriceVnd']!=null||item['unitPriceVnd']!=null||item['packPrices']!=null)){
          return _invalid('Giá chưa được duyệt.');
        }
        final min = hidden?null:_integer(item['minPriceVnd'], 0, 1000000000000);
        result.addAll({'unit': _text(item['unit'], 40), 'minPriceVnd': min,
          'maxPriceVnd': hidden?null:_integer(item['maxPriceVnd'], min!, 1000000000000),
          'imageKey': item['imageKey'] == null ? null : _image(item['imageKey'])});
        for(final key in ['retailEnabled','retailOrderable','showUnitPrice']){
          if(item.containsKey(key)){
            if(item[key] is! bool)return _invalid('Thiết lập giá không hợp lệ.');
            result[key]=item[key];
          }
        }
        if(item['productLine']!=null){
          if(!const ['NOTEBOOK','STATIONERY'].contains(item['productLine']))return _invalid('Nhóm sản phẩm không hợp lệ.');
          result['productLine']=item['productLine'];
        }
        if(item.containsKey('minUnitPriceVnd')||item.containsKey('maxUnitPriceVnd')){
          final lo=item['minUnitPriceVnd'],hi=item['maxUnitPriceVnd'];
          if((lo==null)!=(hi==null))return _invalid('Khoảng giá đơn vị không hợp lệ.');
          result['minUnitPriceVnd']=lo==null?null:_integer(lo,0,1000000000000);
          result['maxUnitPriceVnd']=hi==null?null:_integer(hi,result['minUnitPriceVnd'] as int,1000000000000);
        }
        if(item['packPrices']!=null){
          final raw=_map(item['packPrices']), prices=<String,dynamic>{};
          for(final e in raw.entries){
            if(!catalogPackUnits.contains(e.key)||(item['productLine']=='NOTEBOOK'&&e.key!='Thùng'))return _invalid('Đơn vị không hợp lệ.');
            final range=_map(e.value),min=_integer(range['min'],1,1000000000000);
            prices[e.key]={'min':min,'max':_integer(range['max'],min,1000000000000)};
          }
          result['packPrices']=prices;
        }
      }
      return result;
    }).toList(), (v) => v['id'] as String);
    final products = catalog('featuredProducts', true), categories = catalog('featuredCategories', false);
    final counts = {'hero': banners.length, 'promotions': promotions.length,
      'featuredProducts': products.length, 'featuredCategories': categories.length,
      'popup': popups.length};
    for (final kind in homeKinds) {
      if (blocks.contains(kind) != (counts[kind]! > 0)) return _invalid('Danh sách khối không đồng nhất.');
    }
    for (final item in [...banners, ...promotions, ...popups]) {
      if (!activeAt(item, serverTime)) return _invalid('Lịch hiển thị không đồng nhất.');
    }
    final change = _utc(m['nextChangeAt']);
    final nextChange = change == null ? null : DateTime.parse(change);
    if (nextChange != null && !nextChange.isAfter(serverTime)) return _invalid('Lịch làm mới không hợp lệ.');
    return CustomerHomeSnapshot._(serverTime, nextChange,
      Duration(seconds: _integer(m['refreshAfterSeconds'], 1, 300)), blocks,
      _integer(m['heroSlideSeconds'], 2, 60),
      m.containsKey('popupSlideSeconds') ? _integer(m['popupSlideSeconds'], 2, 60) : 5,
      banners, promotions, products, categories, popups);
  }

  static bool activeAt(HomeMap item, DateTime now) {
    final start = item['startAt'] as String?, end = item['endAt'] as String?;
    return item['enabled'] == true && (start == null || !now.isBefore(DateTime.parse(start))) &&
      (end == null || now.isBefore(DateTime.parse(end)));
  }
}
