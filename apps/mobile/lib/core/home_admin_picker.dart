import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'catalog_images.dart';
import 'catalog_panel.dart' show rows, row, itemId, asText;
import 'home_content.dart';

class HomeChoice {
  const HomeChoice(this.id, this.title, {this.detail = '', this.imageKey, this.line, this.active = true});
  final String id, title, detail;
  final Object? imageKey,line;
  final bool active;

  factory HomeChoice.catalog(HomeMap item, {required bool product}) {
    final id = itemId(item);
    final name = asText(item['name']);
    if (name.isEmpty || item['active'] is! bool) throw const AuthFailure('invalid_response');
    return HomeChoice(id, name, detail: product ? asText(item['sku']) : '',
      imageKey: product ? item['imageKey'] : item['iconKey'],line:product?null:item['line'],active: item['active'] as bool);
  }
}

class HomeCatalog {
  HomeCatalog(this.client, this.sessionError);
  final HomeAdminClient client;
  final ValueChanged<AuthFailure> sessionError;
  final _names = <String, Future<HomeChoice>>{};
  Future<List<HomeChoice>>? _groups;

  Future<AuthReply> _call(String path, {String method = 'GET', Map<String, Object?>? body}) async {
    try {
      return await client.api.call('/api/v1/admin/catalog/$path', method: method, body: body, token: client.token);
    } on AuthFailure catch (error) {
      if (error.invalidSession) sessionError(error);
      rethrow;
    }
  }

  void reset() {
    _names.clear();
    _groups = null;
    refreshReads(client.api, {ReadDomain.products, ReadDomain.groups});
  }

  void remember(String kind, HomeChoice choice) {
    _names['$kind:${choice.id}'] = Future.value(choice);
  }

  Future<List<HomeChoice>> groups() async {
    final existing = _groups;
    if (existing != null) return existing;
    final pending = () async {
      final reply = await _call('groups');
      final groups = rows(reply.data['groups']).map((g) => HomeChoice.catalog(g, product: false)).toList();
      for (final choice in groups) {
        remember('category', choice);
      }
      return groups;
    }();
    _groups = pending;
    try {
      return await pending;
    } catch (_) {
      if (identical(_groups, pending)) _groups = null;
      rethrow;
    }
  }

  Future<(List<HomeChoice>, int?)> products(String query, int offset) async {
    final response = await _call('products/search', method: 'POST',
      body: {'groupId': null, 'query': query, 'offset': offset});
    final items = rows(response.data['products']).where((p)=>p['packBaseProductId']==null)
      .map((p) => HomeChoice.catalog(p, product: true)).toList();
    for (final choice in items) {
      remember('product', choice);
    }
    final next = response.data['nextOffset'];
    if (next != null && (next is! int || next <= offset || next > 100000)) {
      throw const AuthFailure('invalid_response');
    }
    return (items, next as int?);
  }

  Future<HomeChoice> lookup(String kind, String id) => _names.putIfAbsent('$kind:$id', () async {
    if (kind == 'category') {
      final choices = await groups();
      return choices.firstWhere((c) => c.id == id, orElse: () => throw const AuthFailure('not_found', 404));
    }
    final reply = await _call('products/$id');
    final choice = HomeChoice.catalog(row(reply.data['product']), product: true);
    if (choice.id != id) throw const AuthFailure('invalid_response');
    return choice;
  });

  Future<HomeChoice?> choose(BuildContext context, String kind, {Set<String> excluded = const {}}) =>
    Navigator.of(context).push<HomeChoice>(MaterialPageRoute(builder: (_) =>
      _HomeCatalogPicker(catalog: this, kind: kind, excluded: excluded)));
}

class HomeReferenceLabel extends StatelessWidget {
  const HomeReferenceLabel({super.key, required this.catalog, required this.kind, required this.id});
  final HomeCatalog catalog;
  final String kind, id;
  @override
  Widget build(BuildContext context) => FutureBuilder<HomeChoice>(
    future: catalog.lookup(kind, id),
    builder: (context, snapshot) {
      final choice = snapshot.data;
      if (choice != null) {
        return Text(choice.active ? choice.title : '${choice.title} (đã tắt)',
          maxLines: 2, overflow: TextOverflow.ellipsis);
      }
      if (snapshot.hasError) return Text('Không đọc được mục: $id', maxLines: 2, overflow: TextOverflow.ellipsis);
      return const Text('Đang tải tên…');
    },
  );
}

class _HomeCatalogPicker extends StatefulWidget {
  const _HomeCatalogPicker({required this.catalog, required this.kind, required this.excluded});
  final HomeCatalog catalog;
  final String kind;
  final Set<String> excluded;
  @override
  State<_HomeCatalogPicker> createState() => _HomeCatalogPickerState();
}

class _HomeCatalogPickerState extends State<_HomeCatalogPicker> {
  final _query = TextEditingController();
  List<HomeChoice> _items = [];
  String _applied = '';
  int? _next;
  bool _busy = false;
  String? _error;
  bool get product => widget.kind == 'product';

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _query.dispose();
    super.dispose();
  }

  Future<void> _load({bool more = false}) async {
    if (_busy || (more && _next == null)) return;
    final query = more ? _applied : _query.text.trim();
    setState(() { _busy = true; _error = null; });
    try {
      final (items, next) = product
        ? await widget.catalog.products(query, more ? _next! : 0)
        : ((await widget.catalog.groups()).where((g) => g.title.toLowerCase().contains(query.toLowerCase())).toList(), null);
      if (!mounted) return;
      setState(() {
        _applied = query;
        _items = more ? [..._items, ...items] : items;
        _next = next;
      });
    } catch (error) {
      if (mounted) setState(() => _error = homeError(error));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: Text(product ? 'Chọn sản phẩm' : 'Chọn danh mục')),
    body: SafeArea(child: Column(children: [
      Padding(padding: const EdgeInsets.all(12), child: TextField(
        controller: _query, enabled: !_busy, maxLength: 100, textInputAction: TextInputAction.search,
        onSubmitted: (_) => _load(),
        decoration: InputDecoration(labelText: product ? 'Tên hoặc mã SP' : 'Tên danh mục', counterText: '',
          suffixIcon: IconButton(tooltip: 'Tìm kiếm', onPressed: _busy ? null : () => _load(), icon: const Icon(Icons.search))),
      )),
      if (_busy) const LinearProgressIndicator(),
      if (_error != null) Padding(padding: const EdgeInsets.all(12), child: Text(_error!)),
      Expanded(child: ListView(
        padding: const EdgeInsets.symmetric(horizontal: 8),
        children: [
          if (_items.isEmpty && !_busy && _error == null)
            const Padding(padding: EdgeInsets.all(16), child: Text('Không có kết quả phù hợp.')),
          for (final choice in _items)
            ListTile(
              leading: product ? CatalogImage(imageKey: choice.imageKey, size: 44) : CategoryIcon(iconKey:choice.imageKey,line:choice.line,size:44),
              title: Text(choice.title),
              subtitle: Text([if (choice.detail.isNotEmpty) choice.detail,
                if (!choice.active) 'Đã tắt',
                if (widget.excluded.contains(choice.id)) 'Đã chọn'].join(' · ')),
              enabled: !_busy && choice.active && !widget.excluded.contains(choice.id),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => Navigator.pop(context, choice),
            ),
          if (_next != null) TextButton(onPressed: _busy ? null : () => _load(more: true), child: const Text('Tải thêm')),
          if (_error != null) TextButton(onPressed: _busy ? null : () => _load(), child: const Text('Thử lại')),
        ],
      )),
    ])),
  );
}
