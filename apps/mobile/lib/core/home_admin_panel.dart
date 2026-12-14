import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'catalog_images.dart';
import 'home_content.dart';
import 'featured_category_grid.dart';
import 'home_admin_picker.dart';
import 'home_admin_item.dart';
import 'popup_carousel.dart';
import 'ui_feedback.dart';

class HomeAdminPanel extends StatefulWidget {
  const HomeAdminPanel({super.key, required this.api, required this.token, required this.sessionError,
    this.upload});
  final AuthApi api;
  final String token;
  final ValueChanged<AuthFailure> sessionError;
  final HomeImageUpload? upload;

  @override
  State<HomeAdminPanel> createState() => _HomeAdminPanelState();
}

class _HomeAdminPanelState extends State<HomeAdminPanel> {
  late final _client = HomeAdminClient(widget.api, widget.token);
  late final _catalog = HomeCatalog(_client, widget.sessionError);
  HomeAdminState? _saved;
  HomeDraft? _draft;
  bool _busy = false, _confirming = false, _needsReload = false;
  String? _error;
  bool get _dirty => _draft != null && !_draft!.same(_saved?.draft);

  @override
  void initState() {
    super.initState();
    _load();
  }

  void _failure(Object error, {bool write = false}) {
    if (!mounted) return;
    setState(() {
      _error = homeError(error);
      if (write && (error is! AuthFailure ||
          const ['home_revision_conflict', 'unavailable', 'invalid_response', 'session_changed', 'storage'].contains(error.code))) {
        // A timeout can arrive after a successful CAS. Never guess a revision
        // or silently retry publication; keep the local draft until reload.
        _needsReload = true;
      }
    });
    if (error is AuthFailure && error.invalidSession) widget.sessionError(error);
  }

  Future<bool> _confirm(String title, String message, String action) async {
    if (_confirming || !mounted) return false;
    _confirming = true;
    try {
      return await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
        title: Text(title), content: Text(message),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Hủy')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(action)),
        ],
      )) == true;
    } finally {
      _confirming = false;
    }
  }

  Future<void> _load({bool reload = false}) async {
    if (_busy) return;
    if (reload && _dirty && !await _confirm('Tải lại nội dung?',
        'Thay đổi chưa lưu trên thiết bị sẽ bị bỏ nếu tải lại thành công.', 'Tải lại')) {
      return;
    }
    if (!mounted || _busy) return;
    setState(() { _busy = true; _error = null; });
    try {
      final state = await _client.load();
      if (!mounted) return;
      if (reload) _catalog.reset();
      setState(() {
        _saved = state;
        _draft = state.draft.copy();
        _needsReload = false;
      });
    } catch (error) {
      _failure(error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _exit() async {
    if (_busy || _confirming) return;
    if (_dirty && !await _confirm('Bỏ thay đổi chưa lưu?',
        'Bản nháp trên máy chủ và nội dung đã xuất bản không bị thay đổi.', 'Thoát')) {
      return;
    }
    if (mounted) Navigator.pop(context);
  }

  Future<void> _mutate(Future<HomeAdminState> Function() request, String success) async {
    if (_busy || _needsReload) return;
    setState(() { _busy = true; _error = null; });
    try {
      final state = await request();
      if (!mounted) return;
      setState(() {
        _saved = state;
        _draft = state.draft.copy();
      });
      tandoToast(context, success);
    } catch (error) {
      _failure(error, write: true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _save() async {
    final state = _saved, draft = _draft;
    if (state == null || draft == null || !_dirty) return;
    // Local validation is separate from an uncertain write result.
    final HomeDraft checked;
    try {
      checked = draft.copy();
    } catch (error) {
      _failure(error);
      return;
    }
    await _mutate(() => _client.save(state, checked), 'Đã lưu bản nháp. Chưa xuất bản.');
  }

  Future<void> _publish({required bool clear}) async {
    final state = _saved;
    if (_busy || _needsReload || _dirty || state == null || state.revision == 0) return;
    if (clear && state.published == null) return;
    final yes = await _confirm(clear ? 'Ngừng xuất bản?' : 'Xuất bản trang chủ?',
      clear ? 'Khách hàng sẽ không còn thấy các nội dung đã xuất bản. Bản nháp vẫn được giữ.'
        : 'Bản nháp đã lưu sẽ thay thế nội dung khách hàng đang thấy. Máy chủ sẽ kiểm tra ảnh và các liên kết.',
      clear ? 'Ngừng xuất bản' : 'Xuất bản');
    if (!yes || !mounted || _busy || _dirty || _saved != state) return;
    await _mutate(() => _client.publish(state, clear: clear),
      clear ? 'Đã ngừng xuất bản.' : 'Đã xuất bản nội dung.');
  }

  void _change(VoidCallback change) {
    if (_busy) return;
    setState(change);
  }

  HomeDraft _candidate(String kind, int? index, HomeMap value) {
    final copy = _draft!.copy();
    final list = copy.items(kind);
    if (index == null) {
      list.add(value);
    } else {
      list[index] = value;
    }
    return HomeDraft.fromJson(copy.toJson());
  }

  Future<void> _edit(String kind, [int? index]) async {
    if (_busy) return;
    final list = _draft!.items(kind);
    if (index == null && list.length >= homeLimits[kind]!) return;
    final value = await Navigator.of(context).push<HomeMap>(MaterialPageRoute(builder: (_) =>
      HomeItemEditor(kind: kind, initial: index == null ? null : list[index],
        promotions: _draft!.promotions, catalog: _catalog,
        upload: widget.upload ?? (kind == 'popup' ? CatalogImages.pickPopupAndUpload : CatalogImages.pickAndUpload),
        validate: (item) {
          final candidate = _candidate(kind, index, item);
          return candidate.items(kind)[index ?? candidate.items(kind).length - 1];
        })));
    if (!mounted || value == null) return;
    try {
      final next = _candidate(kind, index, value);
      setState(() => _draft = next);
    } catch (error) {
      _failure(error);
    }
  }

  Future<void> _remove(String kind, int index) async {
    if (_busy) return;
    final yes = await _confirm('Xóa mục khỏi bản nháp?',
      kind == 'promotions'
        ? 'Các banner và popup liên kết đến khuyến mãi này sẽ được bỏ CTA. Ảnh R2 không bị xóa.'
        : 'Mục sẽ bị xóa khỏi bản nháp. Nội dung đã xuất bản chưa thay đổi.',
      'Xóa mục');
    if (!yes || !mounted || _busy) return;
    setState(() => _draft!.deleteItem(kind, index));
  }

  Future<void> _chooseFeatured(String kind) async {
    if (_busy) return;
    final list = _draft!.featured(kind);
    if (list.length >= 30) return;
    final choice = await _catalog.choose(context, kind == 'featuredProducts' ? 'product' : 'category',
      excluded: list.toSet());
    if (!mounted || choice == null || _busy || list.contains(choice.id) || list.length >= 30) return;
    setState(() => list.add(choice.id));
  }

  void _previewItem(String kind, HomeMap item) {
    showDialog<void>(context: context, builder: (ctx) => AlertDialog(
      title: const Text('Xem trước nội dung'),
      content: SizedBox(width: 420, child: SingleChildScrollView(child: HomeItemPreview(kind: kind, item: item))),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Đóng'))],
    ));
  }

  void _preview(HomeDraft draft, String title) {
    Navigator.of(context).push<void>(MaterialPageRoute(builder: (_) =>
      _HomePreview(draft: draft.copy(), catalog: _catalog, title: title)));
  }

  Widget _itemRow(String kind, int index) {
    final list = _draft!.items(kind), item = list[index];
    return ListTile(
      key: ValueKey(item['id']), contentPadding: const EdgeInsets.symmetric(horizontal: 8),
      leading: CatalogImage(imageKey: item['imageKey'], size: 48),
      title: Text(homeItemTitle(item), maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: Text(homeScheduleLabel(item)),
      onTap: _busy ? null : () => _edit(kind, index),
      trailing: PopupMenuButton<String>(
        enabled: !_busy, tooltip: 'Tùy chọn nội dung',
        onSelected: (action) {
          switch (action) {
            case 'edit': _edit(kind, index);
            case 'preview': _previewItem(kind, item);
            case 'up': _change(() => moveHomeItem(list, index, index - 1));
            case 'down': _change(() => moveHomeItem(list, index, index + 1));
            case 'delete': _remove(kind, index);
          }
        },
        itemBuilder: (_) => [
          const PopupMenuItem(value: 'edit', child: Text('Sửa')),
          const PopupMenuItem(value: 'preview', child: Text('Xem trước')),
          PopupMenuItem(value: 'up', enabled: index > 0, child: const Text('Đưa lên')),
          PopupMenuItem(value: 'down', enabled: index < list.length - 1, child: const Text('Đưa xuống')),
          const PopupMenuItem(value: 'delete', child: Text('Xóa khỏi nháp')),
        ],
      ),
    );
  }

  Widget _featuredRow(String kind, int index) {
    final list = _draft!.featured(kind), id = list[index];
    return ListTile(
      key: ValueKey(id), contentPadding: const EdgeInsets.symmetric(horizontal: 8),
      leading: Text('${index + 1}'),
      title: HomeReferenceLabel(catalog: _catalog, kind: kind == 'featuredProducts' ? 'product' : 'category', id: id),
      trailing: PopupMenuButton<String>(
        enabled: !_busy, tooltip: 'Tùy chọn nổi bật',
        onSelected: (action) {
          _change(() {
            switch (action) {
              case 'up': moveHomeItem(list, index, index - 1);
              case 'down': moveHomeItem(list, index, index + 1);
              case 'delete': list.removeAt(index);
            }
          });
        },
        itemBuilder: (_) => [
          PopupMenuItem(value: 'up', enabled: index > 0, child: const Text('Đưa lên')),
          PopupMenuItem(value: 'down', enabled: index < list.length - 1, child: const Text('Đưa xuống')),
          const PopupMenuItem(value: 'delete', child: Text('Bỏ khỏi nổi bật')),
        ],
      ),
    );
  }

  Widget _section(int index) {
    final draft = _draft!, block = draft.blocks[index];
    final kind = block['kind'] as String, enabled = block['enabled'] as bool;
    final count = draft.count(kind);
    final list = homeLists.containsKey(kind);
    return Card(key: ValueKey('home-block-$kind'), child: ExpansionTile(
      key: PageStorageKey('home-section-$kind'),
      title: Text(homeTitles[kind]!),
      subtitle: Text('${enabled ? 'Bật' : 'Tắt'} · $count mục'),
      childrenPadding: const EdgeInsets.fromLTRB(12, 0, 12, 12),
      children: [
        SwitchListTile(contentPadding: EdgeInsets.zero, title: const Text('Hiển thị khối'),
          value: enabled, onChanged: _busy ? null : (value) => _change(() => block['enabled'] = value)),
        Align(alignment: Alignment.centerLeft, child: Wrap(spacing: 4, children: [
          TextButton.icon(onPressed: _busy || index == 0 ? null :
            () => _change(() => moveHomeItem(draft.blocks, index, index - 1)),
            icon: const Icon(Icons.arrow_upward), label: const Text('Khối lên')),
          TextButton.icon(onPressed: _busy || index == draft.blocks.length - 1 ? null :
            () => _change(() => moveHomeItem(draft.blocks, index, index + 1)),
            icon: const Icon(Icons.arrow_downward), label: const Text('Khối xuống')),
        ])),
        if (kind == 'hero' || kind == 'popup') Padding(padding: const EdgeInsets.only(top: 8, bottom: 8),
          child: DropdownButtonFormField<int>(
            key: ValueKey('$kind-${kind == 'hero' ? draft.heroSlideSeconds : draft.popupSlideSeconds}'),
            initialValue: kind == 'hero' ? draft.heroSlideSeconds : draft.popupSlideSeconds,
            isExpanded: true, menuMaxHeight: 320,
            decoration: InputDecoration(labelText: kind == 'hero' ? 'Chuyển ảnh sau (giây)' : 'Chuyển popup sau (giây)'),
            items: [for (var sec = 2; sec <= 60; sec++) DropdownMenuItem(value: sec, child: Text('$sec giây'))],
            onChanged: _busy ? null : (value) {
              if (value != null) {
                _change(() {
                  if (kind == 'hero') {
                    draft.heroSlideSeconds = value;
                  } else {
                    draft.popupSlideSeconds = value;
                  }
                });
              }
            })),
        if (count == 0) const Padding(padding: EdgeInsets.all(8), child: Text('Chưa có nội dung.')),
        for (var i = 0; i < count; i++) list ? _itemRow(kind, i) : _featuredRow(kind, i),
        Align(alignment: Alignment.centerLeft, child: OutlinedButton.icon(
          onPressed: _busy || count >= (list ? homeLimits[kind]! : 30) ? null :
            list ? () => _edit(kind) : () => _chooseFeatured(kind),
          icon: const Icon(Icons.add), label: Text(list ? 'Thêm mục' : 'Chọn từ cửa hàng'))),
      ],
    ));
  }

  Widget _status() {
    final state = _saved!, draft = _draft!;
    final live = state.published;
    final hasSavedChange = live == null || !state.draft.same(live);
    return Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(
      crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(live == null ? 'Chưa xuất bản' : 'Đang xuất bản · bản ${state.publishedRevision}',
          style: Theme.of(context).textTheme.titleMedium),
        const SizedBox(height: 4),
        Text(_dirty ? 'Có thay đổi chưa lưu trên thiết bị.'
          : state.revision == 0 ? 'Chưa có bản nháp.'
          : hasSavedChange ? 'Đã lưu nháp · chưa đưa thay đổi lên trang khách.'
          : 'Bản nháp trùng nội dung đã xuất bản.'),
        if (_needsReload) const Padding(padding: EdgeInsets.only(top: 8),
          child: Text('Cần tải lại để xác nhận revision trước khi tiếp tục ghi.')),
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!,
          style: TextStyle(color: Theme.of(context).colorScheme.error))),
        if (_busy) const Padding(padding: EdgeInsets.symmetric(vertical: 8), child: LinearProgressIndicator()),
        const SizedBox(height: 8),
        Wrap(spacing: 8, runSpacing: 4, children: [
          FilledButton(onPressed: !_busy && !_needsReload && _dirty ? _save : null, child: const Text('Lưu nháp')),
          FilledButton.tonal(onPressed: !_busy && !_needsReload && !_dirty && state.revision > 0 && hasSavedChange
            ? () => _publish(clear: false) : null, child: const Text('Xuất bản')),
          if (live != null) OutlinedButton(onPressed: !_busy && !_needsReload && !_dirty
            ? () => _publish(clear: true) : null, child: const Text('Ngừng xuất bản')),
        ]),
        Wrap(spacing: 4, children: [
          TextButton.icon(onPressed: _busy ? null : () => _preview(draft, 'Xem trước bản nháp'),
            icon: const Icon(Icons.visibility_outlined), label: const Text('Xem nháp')),
          if (live != null) TextButton(onPressed: _busy ? null : () => _preview(live, 'Xem bản đã xuất bản'),
            child: const Text('Xem bản đã xuất bản')),
        ]),
      ],
    )));
  }

  @override
  Widget build(BuildContext context) => PopScope(
    canPop: !_dirty && !_busy,
    onPopInvokedWithResult: (didPop, _) {
      if (!didPop) _exit();
    },
    child: Scaffold(
      appBar: AppBar(title: const Text('Nội dung trang chủ'), actions: [
        IconButton(tooltip: 'Tải lại nội dung', onPressed: _busy ? null : () => _load(reload: true),
          icon: const Icon(Icons.refresh)),
      ]),
      body: SafeArea(child: _draft == null
        ? Center(child: _busy ? const CircularProgressIndicator() : Padding(
          padding: const EdgeInsets.all(20), child: Column(mainAxisSize: MainAxisSize.min, children: [
            Text(_error ?? 'Chưa tải được nội dung.', textAlign: TextAlign.center),
            TextButton(onPressed: () => _load(reload: true), child: const Text('Tải lại')),
          ])))
        : ListView(padding: const EdgeInsets.all(12), children: [
          _status(),
          const Padding(padding: EdgeInsets.symmetric(vertical: 8),
            child: Text('Mở từng khối để chỉnh sửa. Khối trống hoặc tắt sẽ tự ẩn ở app khách.')),
          for (var i = 0; i < _draft!.blocks.length; i++) _section(i),
        ])),
    ),
  );
}

class _HomePreview extends StatelessWidget {
  const _HomePreview({required this.draft, required this.catalog, required this.title});
  final HomeDraft draft;
  final HomeCatalog catalog;
  final String title;
  @override
  Widget build(BuildContext context) {
    final now = DateTime.now().toUtc();
    final children = <Widget>[];
    for (final block in draft.blocks) {
      if (block['enabled'] != true) continue;
      final kind = block['kind'] as String;
      final Widget content;
      if (homeLists.containsKey(kind)) {
        final items = draft.items(kind).where((item) => homeScheduleLabel(item, now: now) == 'Đang trong lịch').toList();
        if (items.isEmpty) continue;
        if (kind == 'hero') {
          content = _HeroPreview(items: items, seconds: draft.heroSlideSeconds);
        } else if (kind == 'popup') {
          content = Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            const Text('Mô phỏng carousel popup, chưa tính cooldown theo tài khoản. Vuốt ngang để xem.'),
            SizedBox(height: 420, child: CustomerPopupCarousel(
              campaigns: items, seconds: draft.popupSlideSeconds, running: false)),
          ]);
        } else {
          content = Column(children: [
            for (final item in items) ListTile(
              leading: CatalogImage(imageKey: item['imageKey'], size: 56), title: Text(homeItemTitle(item)),
              trailing: const Icon(Icons.chevron_right),
              onTap: () => showDialog<void>(context: context, builder: (ctx) => AlertDialog(
                title: Text(homeItemTitle(item)),
                content: SizedBox(width: 420, child: SingleChildScrollView(child: HomeItemPreview(kind: kind, item: item))),
                actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Đóng'))],
              )),
            ),
          ]);
        }
      } else {
        final ids = draft.featured(kind);
        if (ids.isEmpty) continue;
        if (kind == 'featuredCategories') {
          content = FutureBuilder<List<HomeChoice>>(future: catalog.groups(),
            builder: (context, snapshot) {
              if (snapshot.hasError) return const Text('Không tải được danh mục để xem trước.');
              if (!snapshot.hasData) return const Center(child: CircularProgressIndicator());
              final active = {for (final choice in snapshot.data!) if (choice.active) choice.id: choice};
              final categories = <HomeMap>[
                for (final id in ids) if (active.containsKey(id))
                  {'id':id,'name':active[id]!.title,'iconKey':active[id]!.imageKey,'line':active[id]!.line},
              ];
              if (categories.isEmpty) return const Text('Không có danh mục đang hoạt động.');
              return FeaturedCategoryGrid(categories: categories);
            });
        } else {
          content = Column(children: [
            for (final id in ids) ListTile(title: HomeReferenceLabel(catalog: catalog, kind: 'product', id: id)),
          ]);
        }
      }
      children.add(Card(child: Padding(padding: const EdgeInsets.all(12),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Text(homeTitles[kind]!, style: Theme.of(context).textTheme.titleMedium),
          const SizedBox(height: 8), content,
        ]))));
    }
    return Scaffold(appBar: AppBar(title: Text(title)), body: SafeArea(child: ListView(
      padding: const EdgeInsets.all(12), children: [
        const Text('Mô phỏng theo lịch hiện tại trên thiết bị. App khách còn lọc khả năng hiển thị của SP/DM và cooldown.'),
        const SizedBox(height: 12),
        if (children.isEmpty) const Text('Không có khối đang hiển thị.'),
        ...children,
      ],
    )));
  }
}

class _HeroPreview extends StatefulWidget {
  const _HeroPreview({required this.items, required this.seconds});
  final List<HomeMap> items;
  final int seconds;
  @override
  State<_HeroPreview> createState() => _HeroPreviewState();
}

class _HeroPreviewState extends State<_HeroPreview> {
  int index = 0;
  @override
  Widget build(BuildContext context) => Column(children: [
    AspectRatio(aspectRatio: 16 / 9, child: PageView.builder(
      itemCount: widget.items.length, onPageChanged: (value) => setState(() => index = value),
      itemBuilder: (_, i) => HomeArtwork(imageKey: widget.items[i]['imageKey']),
    )),
    Text(homeItemTitle(widget.items[index])),
    if (widget.items.length > 1)
      Text('${index + 1}/${widget.items.length} · Vuốt để xem · Chuyển mỗi ${widget.seconds} giây'),
  ]);
}
