import 'dart:convert';
import 'package:flutter/material.dart';
import 'admin_client.dart' show operationId;
import 'auth_api.dart';
import 'catalog_images.dart';
import 'home_admin_picker.dart';
import 'home_content.dart';

typedef HomeImageUpload = Future<String?> Function(AuthApi api, String token);

String homeItemTitle(HomeMap item) {
  final title = item['title'] as String;
  return title.isEmpty ? 'Banner không tiêu đề' : title;
}

String homeScheduleLabel(HomeMap item, {DateTime? now}) {
  if (item['enabled'] != true) return 'Đã tắt';
  final time = (now ?? DateTime.now()).toUtc();
  final start = item['startAt'] as String?;
  final end = item['endAt'] as String?;
  if (end != null && !time.isBefore(DateTime.parse(end))) return 'Đã hết hạn';
  if (start != null && time.isBefore(DateTime.parse(start))) return 'Chờ hiển thị';
  return 'Đang trong lịch';
}

class HomeArtwork extends StatelessWidget {
  const HomeArtwork({super.key, required this.imageKey});
  final Object? imageKey;
  @override
  Widget build(BuildContext context) {
    Widget placeholder() => ColoredBox(color: Theme.of(context).colorScheme.surfaceContainerHighest,
      child: const Center(child: Icon(Icons.image_not_supported_outlined, size: 40)));
    return AspectRatio(aspectRatio: 16 / 9, child: ClipRRect(borderRadius: BorderRadius.circular(10),
      child: CatalogImages.canDisplay(imageKey)
        ? Image.network('${CatalogImages.origin}/v1/images/$imageKey', fit: BoxFit.contain,
            errorBuilder: (_, _, _) => placeholder())
        : placeholder()));
  }
}

class HomeItemPreview extends StatelessWidget {
  const HomeItemPreview({super.key, required this.item, required this.kind});
  final HomeMap item;
  final String kind;
  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
      if (item['imageKey'] != null) HomeArtwork(imageKey: item['imageKey']),
      Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(homeItemTitle(item),
        style: Theme.of(context).textTheme.titleMedium)),
      if ((item['description'] as String? ?? '').isNotEmpty)
        SelectableText(item['description'] as String),
      if (kind == 'promotions')
        for (final key in item['album'] as List)
          Padding(padding: const EdgeInsets.only(top: 8), child: HomeArtwork(imageKey: key)),
      if (kind == 'popup' && (item['buttonLabel'] as String).isNotEmpty)
        Padding(padding: const EdgeInsets.only(top: 8), child: FilledButton(
          onPressed: null, child: Text(item['buttonLabel'] as String))),
      if (kind == 'hero' && (item['action'] as Map)['type'] != 'none')
        const Text('Banner có liên kết nội bộ.'),
    ],
  );
}

class HomeItemEditor extends StatefulWidget {
  const HomeItemEditor({super.key, required this.kind, required this.initial,
    required this.promotions, required this.catalog, required this.validate, required this.upload});
  final String kind;
  final HomeMap? initial;
  final List<HomeMap> promotions;
  final HomeCatalog catalog;
  final HomeMap Function(HomeMap) validate;
  final HomeImageUpload upload;

  @override
  State<HomeItemEditor> createState() => _HomeItemEditorState();
}

class _HomeItemEditorState extends State<HomeItemEditor> {
  final _form = GlobalKey<FormState>();
  late final _id = widget.initial?['id'] as String? ?? operationId();
  late final _title = TextEditingController(text: widget.initial?['title'] as String? ?? '');
  late final _description = TextEditingController(text: widget.initial?['description'] as String? ?? '');
  late final _label = TextEditingController(text: widget.initial?['buttonLabel'] as String? ?? '');
  late final _cooldown = TextEditingController(text: (widget.initial?['cooldownSeconds'] ?? 86400).toString());
  late final _start = TextEditingController(text: homeVietnamTime(widget.initial?['startAt'] as String?));
  late final _end = TextEditingController(text: homeVietnamTime(widget.initial?['endAt'] as String?));
  late bool _enabled = widget.initial?['enabled'] as bool? ?? true;
  late String? _image = widget.initial?['imageKey'] as String?;
  late final List<String> _album = List<String>.from(widget.initial?['album'] as List? ?? const []);
  late String _action = (widget.initial?['action'] as Map?)?['type'] as String? ?? 'none';
  late String? _target = (widget.initial?['action'] as Map?)?['targetId'] as String?;
  bool _busy = false, _closing = false;
  late final String _original;
  String? _error;
  bool get hero => widget.kind == 'hero';
  bool get popup => widget.kind == 'popup';
  bool get promotion => widget.kind == 'promotions';

  String _signature() => jsonEncode([_title.text, _description.text, _label.text, _cooldown.text,
    _start.text, _end.text, _enabled, _image, _album, _action, _target]);

  @override
  void initState() {
    super.initState();
    _original = _signature();
  }

  Future<void> _close() async {
    if (_busy || _closing) return;
    if (_signature() != _original) {
      _closing = true;
      final discard = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
        title: const Text('Bỏ chỉnh sửa mục này?'),
        content: const Text('Thay đổi chưa được đưa vào bản nháp. Ảnh đã tải lên R2 không tự xóa.'),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: const Text('Tiếp tục sửa')),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: const Text('Bỏ thay đổi')),
        ],
      ));
      _closing = false;
      if (discard != true || !mounted) return;
    }
    if (mounted) Navigator.pop(context);
  }

  Future<void> _pickSchedule(TextEditingController controller) async {
    if (_busy) return;
    var vietnam = DateTime.now().toUtc().add(const Duration(hours: 7));
    try {
      final old = homeParseVietnamTime(controller.text);
      if (old != null) vietnam = DateTime.parse(old).add(const Duration(hours: 7));
    } on FormatException {
      // Invalid manually typed time may be replaced using the picker.
    }
    final year = vietnam.year.clamp(2000, 2100).toInt();
    final date = await showDatePicker(context: context,
      initialDate: DateTime(year, year == vietnam.year ? vietnam.month : 1, year == vietnam.year ? vietnam.day : 1),
      firstDate: DateTime(2000), lastDate: DateTime(2100, 12, 31));
    if (!mounted || date == null) return;
    final time = await showTimePicker(context: context, initialTime: TimeOfDay(hour: vietnam.hour, minute: vietnam.minute),
      builder: (ctx, child) => MediaQuery(data: MediaQuery.of(ctx).copyWith(alwaysUse24HourFormat: true), child: child!));
    if (!mounted || time == null) return;
    final utc = DateTime.utc(date.year, date.month, date.day, time.hour, time.minute).subtract(const Duration(hours: 7));
    setState(() => controller.text = homeVietnamTime(utc.toIso8601String()));
  }

  Widget _scheduleField(TextEditingController controller, String label) => TextFormField(
    controller: controller, enabled: !_busy, maxLength: 23,
    decoration: InputDecoration(labelText: label, hintText: 'yyyy-MM-dd HH:mm', counterText: '',
      suffixIcon: IconButton(tooltip: 'Chọn lịch $label', onPressed: _busy ? null : () => _pickSchedule(controller),
        icon: const Icon(Icons.calendar_month_outlined))));

  @override
  void dispose() {
    for (final controller in [_title, _description, _label, _cooldown, _start, _end]) {
      controller.dispose();
    }
    super.dispose();
  }

  Future<void> _upload({bool album = false}) async {
    if (_busy || (album && _album.length >= 10)) return;
    setState(() { _busy = true; _error = null; });
    try {
      final client = widget.catalog.client;
      final key = await widget.upload(client.api, client.token);
      if (!mounted || key == null) return;
      if (!CatalogImages.valid(key)) throw const AuthFailure('invalid_image');
      setState(() {
        if (album) {
          if (!_album.contains(key)) _album.add(key);
        } else {
          _image = key;
        }
      });
    } catch (error) {
      if (!mounted) return;
      setState(() => _error = homeError(error));
      if (error is AuthFailure && error.invalidSession) widget.catalog.sessionError(error);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _chooseTarget() async {
    if (_action == 'none' || _busy) return;
    final kind = _action;
    final HomeChoice? choice;
    if (kind == 'promotion') {
      choice = await showDialog<HomeChoice>(context: context, builder: (ctx) => AlertDialog(
        title: const Text('Chọn khuyến mãi'),
        content: SizedBox(width: 400, child: SingleChildScrollView(child: Column(
          mainAxisSize: MainAxisSize.min, children: [
            if (widget.promotions.isEmpty) const Text('Hãy tạo khuyến mãi trước.'),
            for (final p in widget.promotions)
              ListTile(title: Text(homeItemTitle(p)), subtitle: Text(homeScheduleLabel(p)),
                onTap: () => Navigator.pop(ctx, HomeChoice(p['id'] as String, homeItemTitle(p)))),
          ],
        ))),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Đóng'))],
      ));
    } else {
      choice = await widget.catalog.choose(context, kind);
    }
    final targetId = choice?.id;
    if (mounted && targetId != null && kind == _action) {
      setState(() => _target = targetId);
    }
  }

  Widget _targetLabel() {
    final target = _target;
    if (target == null) return const Text('Chưa chọn đích');
    if (_action == 'promotion') {
      final matches = widget.promotions.where((p) => p['id'] == target);
      return Text(matches.isEmpty ? 'Khuyến mãi không tồn tại' : homeItemTitle(matches.first));
    }
    return HomeReferenceLabel(catalog: widget.catalog, kind: _action, id: target);
  }

  HomeMap _value() {
    final item = <String, dynamic>{
      'id': _id, 'title': _title.text.trim(), 'enabled': _enabled,
      'startAt': homeParseVietnamTime(_start.text), 'endAt': homeParseVietnamTime(_end.text), 'imageKey': _image,
    };
    if (promotion) {
      item.addAll({'description': _description.text.trim(), 'album': List.of(_album)});
    } else {
      item['action'] = _action == 'none' ? {'type': 'none'} : {'type': _action, 'targetId': _target};
      if (popup) {
        item.addAll({'description': _description.text.trim(),
          'buttonLabel': _action == 'none' ? '' : _label.text.trim(),
          'cooldownSeconds': int.tryParse(_cooldown.text.trim())});
      }
    }
    return widget.validate(item);
  }

  void _save({bool preview = false}) {
    if (_busy || !_form.currentState!.validate()) return;
    try {
      final item = _value();
      if (preview) {
        showDialog<void>(context: context, builder: (ctx) => AlertDialog(
          title: const Text('Xem trước nội dung'),
          content: SizedBox(width: 420, child: SingleChildScrollView(child: HomeItemPreview(item: item, kind: widget.kind))),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Đóng'))],
        ));
      } else {
        Navigator.pop(context, item);
      }
    } catch (error) {
      setState(() => _error = homeError(error));
    }
  }

  String? _required(String? value) => value == null || value.trim().isEmpty ? 'Không được để trống' : null;

  @override
  Widget build(BuildContext context) => PopScope(canPop: false,
    onPopInvokedWithResult: (didPop, _) { if (!didPop) _close(); }, child: Scaffold(
    appBar: AppBar(title: Text('${widget.initial == null ? 'Thêm' : 'Sửa'} ${homeTitles[widget.kind]!.toLowerCase()}')),
    body: SafeArea(child: Form(key: _form, child: ListView(padding: const EdgeInsets.all(12), children: [
      SwitchListTile(contentPadding: EdgeInsets.zero, title: const Text('Cho phép hiển thị'), value: _enabled,
        onChanged: _busy ? null : (v) => setState(() => _enabled = v)),
      TextFormField(controller: _title, enabled: !_busy, maxLength: 120,
        decoration: InputDecoration(labelText: hero ? 'Tiêu đề (không bắt buộc)' : 'Tiêu đề'),
        validator: hero ? null : _required),
      const SizedBox(height: 8),
      if (_image != null) HomeArtwork(imageKey: _image),
      Wrap(spacing: 8, children: [
        OutlinedButton.icon(onPressed: _busy ? null : () => _upload(), icon: const Icon(Icons.add_photo_alternate_outlined),
          label: Text(_image == null ? 'Chọn ảnh' : 'Đổi ảnh')),
        if (popup && _image != null) TextButton(onPressed: _busy ? null : () => setState(() => _image = null),
          child: const Text('Bỏ ảnh')),
      ]),
      if (!popup && _image == null) const Text('Ảnh bìa là bắt buộc.'),
      if (!hero) ...[
        const SizedBox(height: 8),
        TextFormField(controller: _description, enabled: !_busy, maxLength: popup ? 2000 : 4000,
          minLines: 3, maxLines: 8, keyboardType: TextInputType.multiline,
          decoration: const InputDecoration(labelText: 'Nội dung chi tiết'), validator: promotion ? _required : null),
      ],
      if (promotion) ...[
        Text('Album ảnh (${_album.length}/10)', style: Theme.of(context).textTheme.titleSmall),
        for (var i = 0; i < _album.length; i++)
          ListTile(contentPadding: EdgeInsets.zero, leading: CatalogImage(imageKey: _album[i], size: 44),
            title: Text('Ảnh ${i + 1}'), trailing: Wrap(children: [
              IconButton(tooltip: 'Đưa ảnh lên', icon: const Icon(Icons.arrow_upward), onPressed: _busy || i == 0 ? null :
                () => setState(() => moveHomeItem(_album, i, i - 1))),
              IconButton(tooltip: 'Bỏ ảnh album', icon: const Icon(Icons.close), onPressed: _busy ? null :
                () => setState(() => _album.removeAt(i))),
            ])),
        OutlinedButton.icon(onPressed: _busy || _album.length >= 10 ? null : () => _upload(album: true),
          icon: const Icon(Icons.add_photo_alternate_outlined), label: const Text('Thêm ảnh album')),
      ],
      if (!promotion) ...[
        const SizedBox(height: 12),
        DropdownButtonFormField<String>(initialValue: _action, isExpanded: true,
          decoration: const InputDecoration(labelText: 'Khi bấm vào'),
          items: const [
            DropdownMenuItem(value: 'none', child: Text('Không liên kết')),
            DropdownMenuItem(value: 'product', child: Text('Mở sản phẩm')),
            DropdownMenuItem(value: 'category', child: Text('Mở danh mục')),
            DropdownMenuItem(value: 'promotion', child: Text('Mở khuyến mãi')),
          ],
          onChanged: _busy ? null : (v) {
            if (v != null && v != _action) setState(() { _action = v; _target = null; });
          }),
        if (_action != 'none') ListTile(contentPadding: EdgeInsets.zero, title: _targetLabel(),
          subtitle: const Text('Chọn đích liên kết'), trailing: const Icon(Icons.chevron_right),
          onTap: _busy ? null : _chooseTarget),
      ],
      if (popup) ...[
        if (_action != 'none') TextFormField(controller: _label, enabled: !_busy, maxLength: 80,
          decoration: const InputDecoration(labelText: 'Tên nút CTA'), validator: _required),
        const SizedBox(height: 8),
        TextFormField(controller: _cooldown, enabled: !_busy, keyboardType: TextInputType.number,
          maxLength: 7, decoration: const InputDecoration(labelText: 'Hiện lại sau khi tắt (giây)',
            helperText: '60–2.592.000; 86.400 = 1 ngày', helperMaxLines: 2)),
      ],
      const SizedBox(height: 12),
      Text('Lịch hiển thị · Giờ Việt Nam (UTC+7)', style: Theme.of(context).textTheme.titleSmall),
      const Text('Để trống nếu không giới hạn. Dạng yyyy-MM-dd HH:mm.'),
      const SizedBox(height: 8),
      _scheduleField(_start, 'Bắt đầu'),
      const SizedBox(height: 8),
      _scheduleField(_end, 'Kết thúc'),
      if (_error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(_error!,
        style: TextStyle(color: Theme.of(context).colorScheme.error))),
      if (_busy) const LinearProgressIndicator(),
      const SizedBox(height: 16),
      OutlinedButton.icon(onPressed: _busy ? null : () => _save(preview: true),
        icon: const Icon(Icons.visibility_outlined), label: const Text('Xem trước')),
      FilledButton(onPressed: _busy ? null : () => _save(), child: const Text('Lưu mục vào nháp')),
    ]))),
  ));
}
