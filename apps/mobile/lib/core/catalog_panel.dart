import 'dart:async';
import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'retained_tabs.dart';
import 'catalog_images.dart';
import 'catalog_search.dart';
import 'catalog_packs.dart';
import 'price_import.dart';
import 'ui_feedback.dart';
import 'compact_ui.dart';
import 'admin_pack_dialog.dart';

typedef CatalogCall = Future<AuthReply> Function(String path, {String method, Map<String, Object?>? body});

String money(Object? value) {
  if (value is! int) return '—';
  final digits = value.toString();
  final parts = <String>[];
  for (var end = digits.length; end > 0; end -= 3) {
    parts.insert(0, digits.substring(end < 3 ? 0 : end - 3, end));
  }
  return '${parts.join('.')}đ';
}

List<Map<String, dynamic>> rows(Object? value) {
  if (value is! List || value.any((item) => item is! Map<String, dynamic>)) {
    throw const AuthFailure('invalid_response');
  }
  return value.cast<Map<String, dynamic>>();
}
Map<String, dynamic> row(Object? value) {
  if (value is! Map<String, dynamic>) throw const AuthFailure('invalid_response');
  return value;
}
String itemId(Map<String, dynamic> value) {
  final id = value['id'];
  if (id is! String || !RegExp(r'^[A-Za-z0-9_-]{1,100}$').hasMatch(id)) {
    throw const AuthFailure('invalid_response');
  }
  return id;
}
String asText(Object? value) => value?.toString() ?? '';
String priceRange(Map<String, dynamic> product) =>
  product['minPriceVnd'] is! int || product['maxPriceVnd'] is! int
    ? (product['offlinePriceHidden']==true?'Giá khi kết nối':'Chờ duyệt xem giá')
    : product['minPriceVnd'] == product['maxPriceVnd']
    ? money(product['minPriceVnd'])
    : '${money(product['minPriceVnd'])} – ${money(product['maxPriceVnd'])}';

String packPriceLabel(Map<String,dynamic> product){
  final prices=<String,(int,int)>{};
  for(final pack in catalogPackRows(product)){
    if(pack['priceVnd'] is! int)continue;
    final unit=pack['unit'] as String,price=pack['priceVnd'] as int;
    final old=prices[unit];
    prices[unit]=(old==null||price<old.$1?price:old.$1,old==null||price>old.$2?price:old.$2);
  }
  final home=product['packPrices'];
  if(home is Map){
    for(final unit in const ['Thùng','Cây','Bao']){
      final value=home[unit];
      if(value is Map&&value['min'] is int&&value['max'] is int){
        prices[unit]=(value['min'] as int,value['max'] as int);
      }
    }
  }
  return [for(final unit in const ['Thùng','Cây','Bao'])if(prices.containsKey(unit))
    '$unit: ${money(prices[unit]!.$1)}${prices[unit]!.$1==prices[unit]!.$2?'':' – ${money(prices[unit]!.$2)}'}'].join('\n');
}

TextStyle catalogPriceStyle(BuildContext context, {TextStyle? base}) =>
  (base ?? Theme.of(context).textTheme.titleSmall ?? const TextStyle(fontSize: 14)).copyWith(
    color: Theme.of(context).colorScheme.primary, fontWeight: FontWeight.w700);

// Initial import stores optional carton hints in the existing editable
// description. These are informational only, never order units or prices.
final _variantPackLine = RegExp(r'^SKU ([A-Z0-9][A-Z0-9._-]{0,63}): (1 thùng: [1-9][0-9]{0,5} [^\r\n]+)$');
String catalogPackNote(Map<String, dynamic> product, [Object? sku]) {
  for (final line in asText(product['description']).split('\n')) {
    final match = _variantPackLine.firstMatch(line);
    if (sku != null && match?.group(1) == sku) return match!.group(2)!;
    if (sku == null && line.startsWith('1 thùng: ')) return line;
  }
  return '';
}
String catalogDescription(Map<String, dynamic> product) => asText(product['description'])
  .split('\n').where((line) => !line.startsWith('1 thùng: ') &&
    !(product['hasVariants'] == true && _variantPackLine.hasMatch(line))).join('\n').trim();
bool internalCatalogSku(Object? sku) => RegExp(r'^TD-FAM-[A-F0-9]{12}$').hasMatch(asText(sku));
Widget catalogPackHint(BuildContext context, String note) => Text(note,
  style: Theme.of(context).textTheme.bodySmall?.copyWith(
    color: Theme.of(context).colorScheme.onSurfaceVariant));

class CatalogPanel extends StatefulWidget {
  const CatalogPanel({super.key, required this.admin, required this.api, required this.token,
    required this.sessionError, this.onAdd, this.quick = false, this.initialGroupId, this.readOnly = false});
  final bool readOnly;
  final String? initialGroupId;
  final bool quick;
  final Future<void> Function(List<Map<String, Object?>>)? onAdd;
  final bool admin;
  final AuthApi api;
  final String token;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<CatalogPanel> createState() => _CatalogPanelState();
}

class _CatalogPanelState extends State<CatalogPanel> with RetainedReads<CatalogPanel> {
  @override
  AuthApi get retainedApi => widget.api;
  @override
  Set<ReadDomain> get retainedDomains => {ReadDomain.groups, ReadDomain.products};
  @override
  Duration get retainedTtl => const Duration(minutes: 5);
  @override
  bool get retainedBusy => _busy;
  @override
  Future<void> reloadRetained() => _load(retain:!_searchQueued && _query.text.trim()==_appliedQuery);

  final _query = TextEditingController();
  List<Map<String, dynamic>> _groups = [];
  List<Map<String, dynamic>> _products = [];
  late String? _group = widget.initialGroupId;
  String? _line;
  Iterable<Map<String,dynamic>> get _visibleGroups => _groups.where((g)=>_line==null||g['line']==_line);
  // The requested category may arrive before the asynchronously loaded groups.
  // Keep the request for _load, but never give the dropdown an unknown value.
  String get _visibleGroup => _visibleGroups.any((g) => itemId(g) == _group) ? _group! : '';
  int? _next;
  int _pages = 1;
  String _appliedQuery = '';
  bool _busy = false, _reading = false, _searchQueued = false;
  Timer? _searchTimer;
  CatalogSearch? _activeSearch;
  final _indexFlight = CatalogIndexFlight();
  CatalogReadRequest? _readRequest;
  bool _serverMode = false;
  bool get _blocked => _busy || _searchQueued || _query.text.trim() != _appliedQuery;
  String? _error;
  SessionManager? get _manager => widget.api is SessionManager ? widget.api as SessionManager : null;
  CustomerOffline? get _offline => widget.admin ? null : _manager?.offline;
  String get _prefix => widget.admin ? '/api/v1/admin/catalog' : '/api/v1/catalog';

  @override
  void initState() { super.initState(); _load(); }
  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (!retainedVisible) {
      _searchTimer?.cancel();
    } else if (_searchQueued && !(_searchTimer?.isActive ?? false)) {
      _searchTimer = Timer(const Duration(milliseconds: 200), _runSearch);
    }
  }
  @override
  void dispose() {
    _searchTimer?.cancel();
    _readRequest?.cancel();
    _indexFlight.close();
    _query.dispose();
    super.dispose();
  }

  void _queueSearch({bool immediate = false}) {
    _searchTimer?.cancel();
    _readRequest?.cancel();
    setState(() => _searchQueued = true);
    if (!retainedVisible) return;
    if (immediate) {
      _runSearch();
    } else {
      _searchTimer = Timer(const Duration(milliseconds: 200), _runSearch);
    }
  }
  void _runSearch() {
    if (!mounted || !retainedVisible || !_searchQueued || _busy) return;
    unawaited(_load());
  }
  void _changeGroup(String? id) {
    setState(() { _group = id; _next = null; _products = []; _pages=1; });
    _queueSearch(immediate:true);
  }
  Future<AuthReply> _call(String path, {String method = 'GET', Map<String, Object?>? body}) =>
    widget.api.call('$_prefix/$path', method: method, body: body, token: widget.token);

  void _fail(Object error) {
    if (!mounted) return;
    _error = authMessage(error);
    if (error is AuthFailure && error.invalidSession) widget.sessionError(error);
  }
  Future<void> _refresh() async {
    refreshReads(retainedApi,retainedDomains);
    if(_offline!=null)_serverMode=false;
    await _load(retain:!_searchQueued && _query.text.trim()==_appliedQuery,forceNetwork:true);
  }
  Future<List<Map<String,dynamic>>> _loadGroups({required bool forceNetwork}) async {
    final offline=_offline;
    if(offline==null)return rows((await _call('groups')).data['groups']);
    await _manager!.credential(widget.token);
    final snapshot=await offline.readCatalog('groups');
    if(!forceNetwork&&snapshot?.fresh==true)return snapshot!.rows;
    try{
      final result=offlineGroups((await _call('groups')).data['groups']);
      await offline.saveCatalog('groups',result);
      return result;
    }catch(error){
      if(snapshot!=null&&offlineUnavailable(error)&&DateTime.now().millisecondsSinceEpoch<snapshot.savedAt+86400000)return snapshot.rows;
      rethrow;
    }
  }

  Future<void> _saveDraft(Map<String,dynamic> product,List<Map<String,Object?>> items) async {
    final offline=_offline;
    if(offline==null)throw const AuthFailure('storage');
    await _manager!.credential(widget.token);
    await offline.addDraft(draftLines(product,items));
    if(mounted){
      tandoToast(context,offline.memoryOnly
        ? 'Đã lưu nháp trong RAM. Có thể mất khi đóng trang.'
        : 'Đã lưu giỏ nháp trên thiết bị.');
    }
  }

  Future<void> _load({bool more = false,bool retain = false,bool forceNetwork=false}) async {
    if (_busy || (more && (_next == null || _activeSearch == null || _blocked))) return;
    if (!more && !retain) { _searchTimer?.cancel(); _searchQueued = false; }
    retainedReadStarted();
    final request = CatalogReadRequest();
    _readRequest = request;
    setState(() { _busy = true; _reading = true; _error = null; });
    try {
      final query = more || retain ? _appliedQuery : _query.text.trim();
      final groups = more ? _groups : await request.waitFor(_loadGroups(forceNetwork:forceNetwork));
      for (final g in groups) { itemId(g); }
      final group = groups.any((g) => itemId(g) == _group && (_line==null||g['line']==_line)) ? _group : null;
      final search = more ? _activeSearch! :
        CatalogSearch(widget.api, _call, token:widget.token,startWithServer:_serverMode,indexFlight:_indexFlight,forceNetwork:forceNetwork,allowOffline:!widget.admin);
      final reply = await retainedPages((offset)=>search.page(groupId:group,productLine:_line,query:query,offset:offset,request:request),
        'products', retain && group==_group ? _pages : 1,start:more?_next!:0);
      request.check();
      final products = rows(reply.data['products']);
      for (final p in products) { itemId(p); }
      retainedReadCheck();
      if (!mounted || (!retain && query != _query.text.trim())) return;
      _groups = groups;
      _group = group;
      _appliedQuery = query;
      _activeSearch = search;
      _serverMode = search.usingServerFallback;
      _products = more ? [..._products, ...products] : products;
      final next = reply.data['nextOffset'];
      _next = next is int ? next : null;
      if (more) { _pages++; } else { if (!retain) _pages=1; retainedReadSucceeded(); }
    } on CatalogSearchSuperseded {
      // A newer query owns the result; the index flight may still be useful.
    } catch (error) {
      if (mounted && error is AuthFailure && error.code == 'data_changed') {
        _activeSearch = null;
        _products = [];
        _next = null;
        _pages = 1;
      }
      _fail(error);
    }
    finally {
      _readRequest = null;
      if (mounted) {
        setState(() { _busy = false; _reading = false; });
        retainedFinished();
        if (_searchQueued && retainedVisible && !(_searchTimer?.isActive ?? false)) {
          _searchTimer = Timer(Duration.zero, _runSearch);
        }
      }
    }
  }

  Future<void> _open(Map<String, dynamic> summary) async {
    if (_blocked) return;
    setState(() { _busy = true; _error = null; });
    Map<String, dynamic>? product;
    var draftOnly=false;
    var cartonResult=false;
    try {
      product = row((await _call('products/${itemId(summary)}')).data['product']);
      final baseId=product['packBaseProductId'];
      if(widget.admin&&!widget.readOnly&&baseId!=null){
        cartonResult=true;
        product=null;
        final safeId=itemId({'id':baseId});
        product=row((await _call('products/$safeId')).data['product']);
      }
    }
    catch (error) {
      if(_offline!=null&&offlineUnavailable(error)){
        product=_activeSearch?.localProduct(itemId(summary));
        draftOnly=product!=null;
      }
      if(product==null)_fail(error);
    }
    finally { if (mounted) setState(() => _busy = false); }
    if (!mounted || product == null) return;
    if (widget.admin && !widget.readOnly) {
      if(cartonResult){
        final detail=product;
        await showDialog<void>(context:context,barrierDismissible:false,builder:(_)=>AdminPackDialog(
          product:detail,call:_call,sessionError:widget.sessionError));
        if(mounted)await _load(retain:true);
      }else{await _editProduct(product);}
    } else if (widget.onAdd != null) {
      final detail = product;
      await showDialog<void>(context: context, barrierDismissible: false,
        builder: (_) => ProductCartDialog(product: detail, onAdd: widget.onAdd!,
          onDraft: _offline==null||_manager?.canViewPrice==false?null:(items)=>_saveDraft(detail,items), draftOnly:draftOnly,
          sessionError: widget.sessionError));
    } else {
      final detail = product;
      await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
        title: Text(asText(detail['name'])),
        content: SizedBox(width: 420, child: SingleChildScrollView(child: Column(
          crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
            Center(child: CatalogImage(imageKey: detail['imageKey'], size: 200)),
            Text(priceRange(detail), style: catalogPriceStyle(ctx, base: Theme.of(ctx).textTheme.titleLarge)),
            Text('Đơn vị bán: ${catalogSaleUnit(detail)}'),
            const SizedBox(height: 12),
            if (catalogPackNote(detail).isNotEmpty) catalogPackHint(ctx, catalogPackNote(detail)),
            if (catalogDescription(detail).isNotEmpty) Text(catalogDescription(detail)),
            if(packPriceLabel(detail).isNotEmpty)Text(packPriceLabel(detail),style:catalogPriceStyle(ctx)),
            if (detail['hasVariants'] == true) ...[
              const Divider(),
              Text([detail['optionName1'], detail['optionName2']].whereType<String>().join(' / ')),
              for (final variant in rows(detail['variants'])) ListTile(
                contentPadding: EdgeInsets.zero,
                leading: CatalogImage(imageKey: variant['imageKey'] ?? detail['imageKey'], size: 48),
                title: Text([asText(variant['value1']), asText(variant['value2'])]
                  .where((v) => v.isNotEmpty).join(' · ')),
                subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(asText(variant['sku'])),
                  if (catalogPackNote(detail, variant['sku']).isNotEmpty)
                    catalogPackHint(ctx, catalogPackNote(detail, variant['sku'])),
                ]),
                trailing: Text(money(variant['priceVnd']), style: catalogPriceStyle(ctx)),
              ),
            ] else Text('Mã sản phẩm: ${asText(detail['sku'])}'),
            const SizedBox(height: 12),
          ],
        ))),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Đóng'))],
      ));
    }
  }

  Future<void> _editGroup(Map<String, dynamic>? group) async {
    final saved = await showDialog<Map<String,dynamic>>(context: context, barrierDismissible: false, builder: (_) =>
      _GroupEditor(group: group, call: _call, sessionError: widget.sessionError));
    if (mounted && saved != null) {
      tandoToast(context, 'Đã lưu danh mục.');
      await _load(retain:true);
    }
  }
  Future<void> _editProduct(Map<String, dynamic>? product) async {
    final saved = await showDialog<bool>(context: context, barrierDismissible: false, builder: (_) =>
      _ProductEditor(product: product, groups: _groups, preferredGroup: _group, call: _call, sessionError: widget.sessionError,
        token: widget.token, api: widget.api, imagesEnabled: supportsNativeAuth(widget.api)));
    // A nested group can be saved even when the product draft is cancelled.
    if (mounted) {
      if (saved == true) {
        tandoToast(context, 'Đã lưu sản phẩm.');
      }
      await _load(retain:true);
    }
  }

  Future<void> _importPrices({bool catalog=false}) async {
    final count = await showDialog<int>(context: context, barrierDismissible: false, builder: (_) =>
      PriceImportDialog(call: _call, sessionError: widget.sessionError,catalog:catalog));
    if (mounted && count != null) {
      tandoToast(context, catalog?'Đã nhập $count dòng danh mục.':'Đã cập nhật giá $count mã.');
      await _load(retain:true);
    }
  }

  Future<void> _quickAdd(Map<String,dynamic> product) async {
    if (_blocked || widget.onAdd == null) {
      return;
    }
    if (!catalogRetailOrderable(product) || product['minPriceVnd'] is! int || product['hasVariants'] == true || catalogPackRows(product).isNotEmpty) {
      await _open(product);
      return;
    }
    setState(() => _busy = true);
    try {
      await widget.onAdd!([{'productId': itemId(product), 'variantId': null, 'quantity': 1}]);
    } catch (e) {
      if (mounted) {
        tandoToast(context, authMessage(e), error: true);
        if (e is AuthFailure && e.invalidSession) {
          widget.sessionError(e);
        }
      }
    } finally {
      if (mounted) {
        setState(() => _busy = false);
      }
    }
  }

  // Customer browsing is photo-first. Keep the existing compact list for
  // quick ordering and Admin, with the same search, paging and retained reads.
  Widget _photoGrid() => LayoutBuilder(builder: (context, constraints) {
    const inset = 12.0, gap = 10.0;
    final width = ((constraints.maxWidth - 2 * inset - gap) / 2).clamp(1.0, double.infinity).toDouble();
    final theme = Theme.of(context);
    final nameStyle = (theme.textTheme.titleSmall ?? const TextStyle(fontSize: 14))
      .copyWith(fontWeight: FontWeight.w600, height: 1.25);
    final priceStyle = catalogPriceStyle(context).copyWith(height: 1.25);
    final unitStyle = (theme.textTheme.bodySmall ?? const TextStyle(fontSize: 12))
      .copyWith(color: theme.colorScheme.onSurfaceVariant, height: 1.25);
    // Measure only the visible row's two products. Keep the square photo and
    // align its name, price and unit consecutively, with no stretching spacer.
    double textHeight(String value, TextStyle style, int lines) {
      final painter = TextPainter(
        text: TextSpan(text: value, style: (theme.textTheme.bodyMedium ?? const TextStyle()).merge(style)
          .merge(MediaQuery.boldTextOf(context) ? const TextStyle(fontWeight: FontWeight.bold) : null)),
        maxLines: lines, ellipsis: '…',
        textDirection: Directionality.of(context), textScaler: MediaQuery.textScalerOf(context),
        locale: Localizations.maybeLocaleOf(context))..layout(maxWidth: (width - 18).clamp(1.0, double.infinity).toDouble());
      final height = painter.height.ceilToDouble();
      painter.dispose();
      return height;
    }
    double detailsHeight(Map<String,dynamic> p) =>
      textHeight(asText(p['name']), nameStyle, 2) +
      textHeight(priceRange(p), priceStyle, 2) +
      textHeight(catalogSaleUnit(p), unitStyle, 1) + 24 +
      (packPriceLabel(p).isEmpty?0:textHeight(packPriceLabel(p),priceStyle,6)+4);
    Widget card(Map<String,dynamic> p) => Card(
      key: ValueKey('catalog-card-${itemId(p)}'), margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias, elevation: 0,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14),
        side: BorderSide(color: theme.colorScheme.outlineVariant)),
      child: InkWell(onTap: _blocked ? null : () => _open(p), child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          AspectRatio(aspectRatio: 1, child: CatalogImage(
            key: ValueKey('catalog-preview-${itemId(p)}'), imageKey: p['imageKey'], size: width)),
          Expanded(child: Padding(padding: const EdgeInsets.fromLTRB(9, 7, 9, 7),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(asText(p['name']), style: nameStyle, maxLines: 2, overflow: TextOverflow.ellipsis),
              const SizedBox(height: 4),
              Text(priceRange(p), style: priceStyle, maxLines: 2, overflow: TextOverflow.ellipsis),
              const SizedBox(height: 2),
              Text(catalogSaleUnit(p), style: unitStyle, maxLines: 1, overflow: TextOverflow.ellipsis),
              if(packPriceLabel(p).isNotEmpty)...[
                const SizedBox(height:4),
                Text(packPriceLabel(p),style:priceStyle,maxLines:6,overflow:TextOverflow.ellipsis),
              ],
            ]))),
        ])));
    return CustomScrollView(
      physics: const AlwaysScrollableScrollPhysics(),
      slivers: [
        if (!_busy && _products.isEmpty) const SliverToBoxAdapter(child: Padding(
          padding: EdgeInsets.all(24), child: Center(child: Text('Chưa có sản phẩm phù hợp.')))),
        SliverPadding(padding: const EdgeInsets.all(inset), sliver: SliverList(
          delegate: SliverChildBuilderDelegate((context, rowIndex) {
            final first = _products[rowIndex * 2];
            final second = rowIndex * 2 + 1 < _products.length ? _products[rowIndex * 2 + 1] : null;
            final a = detailsHeight(first), b = second == null ? 0.0 : detailsHeight(second);
            final extent = width + (a > b ? a : b);
            return Padding(padding: EdgeInsets.only(bottom: rowIndex * 2 + 2 < _products.length ? gap : 0),
              child: SizedBox(height: extent, child: Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Expanded(child: card(first)),
                const SizedBox(width: gap),
                Expanded(child: second == null ? const SizedBox.shrink() : card(second)),
              ])));
          }, childCount: (_products.length + 1) ~/ 2))),
        if (_next != null) SliverToBoxAdapter(child: Padding(padding: const EdgeInsets.only(bottom: 12),
          child: TextButton(onPressed: _blocked ? null : () => _load(more: true), child: const Text('Xem thêm')))),
      ],
    );
  });

  // All three catalog screens share the same controls and retained search.
  Widget _catalogFilters(BuildContext context) {
    final height = (56.0 + (MediaQuery.textScalerOf(context).scale(16) - 16)
      .clamp(0.0, double.infinity)).toDouble();
    return SizedBox(height: height, child: Row(
      crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Expanded(flex: 7, child: CatalogSearchField(
          controller: _query, enabled: !_busy || _reading,
          onChanged: (_) => _queueSearch(), onSubmit: () => _queueSearch(immediate: true))),
        const SizedBox(width: 8),
        Expanded(flex: 3, child: DropdownButtonFormField<String>(
          key: ValueKey(_visibleGroup),
          initialValue: _visibleGroup, isExpanded: true, iconSize: 18,
          decoration: const InputDecoration(labelText: 'Danh mục',
            border: OutlineInputBorder(), isDense: true,
            contentPadding: EdgeInsets.symmetric(horizontal: 8, vertical: 10)),
          items: [
            const DropdownMenuItem(value: '', child: Text('Tất cả',
              maxLines: 1, overflow: TextOverflow.ellipsis)),
            for (final g in _visibleGroups) DropdownMenuItem(value: itemId(g), child: Text(
              '${g['code']==null?'':'${g['code']} · '}${asText(g['name'])}${g['active'] == false ? ' (Ngừng bán)' : ''}',
              maxLines: 1, overflow: TextOverflow.ellipsis)),
          ],
          onChanged: _busy ? null : (value) => _changeGroup(value == '' ? null : value),
        )),
      ],
    ));
  }

  @override
  Widget build(BuildContext context) => Column(children: [
    Padding(padding: const EdgeInsets.fromLTRB(12, 8, 12, 4), child: Column(children: [
      if(_groups.any((g)=>g['line']!=null)) Wrap(spacing:8,children:[
        for(final line in const <String?,String>{null:'Tất cả','NOTEBOOK':'Tập Vở','STATIONERY':'VPP'}.entries)
          ChoiceChip(label:Text(line.value),selected:_line==line.key,onSelected:_busy?null:(_){
            setState((){_line=line.key;_group=null;_products=[];_next=null;_pages=1;});
            _queueSearch(immediate:true);
          }),
      ]),
      _catalogFilters(context),
      if(widget.admin&&!widget.readOnly&&_visibleGroup.isNotEmpty)
        Align(alignment: Alignment.centerRight, child: Tooltip(message: 'Sửa danh mục',
          child: TextButton.icon(
            onPressed: _busy ? null : () => _editGroup(_groups.firstWhere((g) => itemId(g) == _group)),
            icon: const Icon(Icons.edit_outlined, size: 18),
            label: const Text('Sửa danh mục')))),
      if(widget.admin&&!widget.readOnly)Padding(padding:const EdgeInsets.only(top:6),child:CompactCatalogActions(
        addProduct:_busy?null:()=>_editProduct(null),
        addGroup:_busy?null:()=>_editGroup(null),
        importPrices:_busy?null:_importPrices,
      )),
      if(widget.admin&&!widget.readOnly) Align(alignment:Alignment.centerRight,child:TextButton.icon(
        onPressed:_busy?null:()=>_importPrices(catalog:true),icon:const Icon(Icons.upload_file),label:const Text('Nhập danh mục Excel (CSV)'))),
    ])),
    if (_offline!=null)
      const Padding(padding:EdgeInsets.symmetric(horizontal:12,vertical:4),
        child:Text('Danh mục lưu trên thiết bị · Giá tham khảo. Có thể lưu giỏ nháp khi mất mạng.')),
    if (_serverMode && _query.text.trim().isNotEmpty)
      Padding(padding:const EdgeInsets.symmetric(horizontal:12),child:Row(children:[
        const Expanded(child:Text('Tìm trên máy chủ: dùng đúng tên có dấu hoặc SKU.')),
        TextButton(onPressed:_busy?null:(){
          setState((){_serverMode=false;_activeSearch=null;_next=null;_products=[];_pages=1;});
          _queueSearch(immediate:true);
        },child:const Text('Thử tìm nhanh')),
      ])),
    if (_reading || _searchQueued) const LinearProgressIndicator(),
    if (_error != null) Padding(padding: const EdgeInsets.all(12), child: Text(_error!)),
    Expanded(child: RefreshIndicator(onRefresh: _refresh,
      child: !widget.admin && !widget.quick ? _photoGrid() : ListView(
      physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.all(12),
      children: [
        if (!_busy && _products.isEmpty) const Padding(padding: EdgeInsets.all(24),
          child: Center(child: Text('Chưa có sản phẩm phù hợp.'))),
        for (final p in _products) Card(child: ListTile(
          leading: widget.quick ? null : CatalogImage(imageKey: p['imageKey'], size: 56),
          title: Text(asText(p['name'])),
          subtitle: widget.quick ? Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
            Text('${p['matchedPriceVnd'] is int ? money(p['matchedPriceVnd']) : priceRange(p)} / ${catalogSaleUnit(p)}',style:catalogPriceStyle(context)),
            if(packPriceLabel(p).isNotEmpty)Text(packPriceLabel(p),style:catalogPriceStyle(context)),
            Text([if(quickSkuLabel(p).isNotEmpty) quickSkuLabel(p),
              if(p['hasVariants']==true) 'Có phân loại'].join(' · ')),
          ]) : Text('${priceRange(p)} / ${catalogSaleUnit(p)}\n'
            '${internalCatalogSku(p['sku']) && p['hasVariants'] == true ? '' : '${asText(p['sku'])} · '}${asText(p['groupName'])}${p['hasVariants'] == true ? ' · Có phân loại' : ''}'
            '${p['active'] == false ? ' · Ngừng bán' : ''}'),
          trailing: widget.quick ? Row(mainAxisSize:MainAxisSize.min,children:[
            if(_offline!=null && _manager?.canViewPrice!=false) IconButton(tooltip:'Lưu nháp',onPressed:_blocked?null:()=>_open(p),
              icon:const Icon(Icons.edit_note)),
            IconButton(tooltip: 'Thêm nhanh', onPressed: _blocked || p['minPriceVnd'] is! int ? null : () => _quickAdd(p),
              icon: const Icon(Icons.add_shopping_cart)),
          ]) : Icon(widget.admin && !widget.readOnly ? Icons.edit_outlined : Icons.chevron_right),
          onTap: _blocked ? null : () => _open(p),
        )),
        if (_next != null) TextButton(onPressed: _blocked ? null : () => _load(more: true),
          child: const Text('Xem thêm')),
      ],
    ))),
  ]);
}

class _GroupEditor extends StatefulWidget {
  const _GroupEditor({required this.group, required this.call, required this.sessionError});
  final Map<String, dynamic>? group;
  final CatalogCall call;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_GroupEditor> createState() => _GroupEditorState();
}
class _GroupEditorState extends State<_GroupEditor> {
  late final _name = TextEditingController(text: asText(widget.group?['name']));
  late final _code = TextEditingController(text: asText(widget.group?['code']));
  late String? _line = widget.group?['line'] as String?;
  late final _sort = TextEditingController(text: asText(widget.group?['sortOrder'] ?? 0));
  late bool _active = widget.group?['active'] != false;
  bool _busy = false;
  @override
  void dispose() { _name.dispose(); _code.dispose(); _sort.dispose(); super.dispose(); }
  Future<void> _save() async {
    final sort = int.tryParse(_sort.text);
    if (_name.text.trim().isEmpty || sort == null || sort < 0 || _line==null ||
        !RegExp(r'^[A-Z0-9][A-Z0-9._-]{0,31}, error: true); return;
    }
    setState(() { _busy = true; });
    try {
      final existing = widget.group;
      final reply = await widget.call(existing == null ? 'groups' : 'groups/${itemId(existing)}',
        method: existing == null ? 'POST' : 'PUT', body: {
          'name': _name.text.trim(), 'code':_code.text.trim().toUpperCase(), 'line':_line, 'active': _active, 'sortOrder': sort,
        });
      final saved = row(reply.data['group']);
      itemId(saved);
      if (mounted) Navigator.pop(context, saved);
    } catch (error) {
      if (mounted) {
        setState(() => _busy = false);
        tandoToast(context, authMessage(error), error: true);
      }
      if (error is AuthFailure && error.invalidSession) widget.sessionError(error);
    }
  }
  @override
  Widget build(BuildContext context) => PopScope(canPop: !_busy, child: AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
    title: Text(widget.group == null ? 'Thêm danh mục' : 'Sửa danh mục'),
    content: SizedBox(width:420,child:SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
      CompactPair(firstFlex:2,secondFlex:1,
        first:TextField(controller:_name,enabled:!_busy,maxLength:120,
          decoration:const InputDecoration(labelText:'Tên danh mục',counterText:'')),
        second:TextField(controller:_sort,enabled:!_busy,keyboardType:TextInputType.number,
          decoration:const InputDecoration(labelText:'Thứ tự'))),
      DropdownButtonFormField<String>(initialValue:_line,decoration:const InputDecoration(labelText:'Nhóm lớn'),
        items:const [DropdownMenuItem(value:'NOTEBOOK',child:Text('Tập Vở')),DropdownMenuItem(value:'STATIONERY',child:Text('VPP'))],
        onChanged:_busy?null:(v)=>setState(()=>_line=v)),
      TextField(controller:_code,enabled:!_busy,maxLength:32,decoration:const InputDecoration(labelText:'Mã danh mục')),
      SwitchListTile(title: const Text('Đang kinh doanh'), value: _active,
        onChanged: _busy ? null : (v) => setState(() => _active = v)),
      if (_busy) const LinearProgressIndicator(),
    ]))),
    actions: [TextButton(onPressed: _busy ? null : () => Navigator.pop(context), child: const Text('Hủy')),
      FilledButton(onPressed: _busy ? null : _save, child: const Text('Lưu'))],
  ));
}

class _VariantDraft {
  _VariantDraft([Map<String, dynamic>? source]) :
    id = source?['id'] as String?,
    sku = TextEditingController(text: asText(source?['sku'])),
    first = TextEditingController(text: asText(source?['value1'])),
    second = TextEditingController(text: asText(source?['value2'])),
    price = TextEditingController(text: asText(source?['priceOverrideVnd'])),
    imageKey = source?['imageKey'] as String?,
    galleryKeys = (source?['galleryKeys'] as List? ?? []).whereType<String>().toList(),
    active = source?['active'] != false;
  final String? id;
  final TextEditingController sku, first, second, price;
  String? imageKey;
  final List<String> galleryKeys;
  bool active;
  void dispose() { sku.dispose(); first.dispose(); second.dispose(); price.dispose(); }
  Map<String, Object?> data(bool two) {
    final override = price.text.trim().isEmpty ? null : int.tryParse(price.text.trim());
    if (sku.text.trim().isEmpty || first.text.trim().isEmpty ||
        (two && second.text.trim().isEmpty) ||
        (price.text.trim().isNotEmpty && (override == null || override < 0))) {
      throw const FormatException('variant');
    }
    return {if (id != null) 'id': id, 'sku': sku.text.trim(), 'value1': first.text.trim(),
      'value2': two ? second.text.trim() : '', 'priceOverrideVnd': override, 'active': active,
      'imageKey': imageKey,'galleryKeys':galleryKeys};
  }
}

class _ProductEditor extends StatefulWidget {
  const _ProductEditor({required this.product, required this.groups, required this.call, required this.sessionError,
    required this.token, required this.api, required this.imagesEnabled, this.preferredGroup});
  final Map<String, dynamic>? product;
  final List<Map<String, dynamic>> groups;
  final String? preferredGroup;
  final String token;
  final AuthApi api;
  final bool imagesEnabled;
  final CatalogCall call;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_ProductEditor> createState() => _ProductEditorState();
}
class _ProductEditorState extends State<_ProductEditor> {
  late final _sku = TextEditingController(text: asText(widget.product?['sku']));
  late final _name = TextEditingController(text: asText(widget.product?['name']));
  late final _unit = TextEditingController(text: asText(widget.product?['unit']));
  late final _price = TextEditingController(text: asText(widget.product?['priceVnd']));
  late final _desc = TextEditingController(text: asText(widget.product?['description']));
  late final _first = TextEditingController(text: asText(widget.product?['optionName1']));
  late final _second = TextEditingController(text: asText(widget.product?['optionName2']));
  late final List<Map<String,dynamic>> _groups = List.of(widget.groups);
  late String? _group = _initialGroup();
  String? _initialGroup() {
    final wanted = widget.product?['groupId'] ?? widget.preferredGroup;
    if (_groups.any((g) => itemId(g) == wanted)) return wanted as String;
    return _groups.isEmpty ? null : itemId(_groups.first);
  }
  Future<void> _createGroup() async {
    if (_locked) return;
    final group = await showDialog<Map<String,dynamic>>(context: context, barrierDismissible: false,
      builder: (_) => _GroupEditor(group: null, call: widget.call, sessionError: widget.sessionError));
    if (!mounted || group == null) return;
    final id = itemId(group);
    setState(() {
      _groups.removeWhere((g) => itemId(g) == id);
      _groups.add(group); _group = id;
    });
  }
  late bool _active = widget.product?['active'] != false;
  late String? _imageKey = widget.product?['imageKey'] as String?;
  late final _gallery = (widget.product?['galleryKeys'] as List? ?? []).whereType<String>().toList();
  late bool _retailEnabled=widget.product?['retailEnabled']!=false;
  bool get _notebook=>_groups.any((g)=>itemId(g)==_group&&g['line']=='NOTEBOOK');
  bool _uploading = false;
  bool get _locked => _busy || _uploading;
  late final List<_VariantDraft> _variants = [
    for (final v in rows(widget.product?['variants'] ?? [])) _VariantDraft(v),
  ];
  bool _busy = false;
  bool get _fixedOptions => _variants.any((v) => v.id != null);
  bool get _two => _second.text.trim().isNotEmpty;
  @override
  void dispose() {
    for (final c in [_sku, _name, _unit, _price, _desc, _first, _second]) { c.dispose(); }
    for (final v in _variants) { v.dispose(); }
    super.dispose();
  }
  Widget _input(TextEditingController c, String label, int max,
    {bool numeric = false, bool fixed = false, ValueChanged<String>? change}) => Padding(
    padding: const EdgeInsets.only(bottom: 12), child: TextField(controller: c, enabled: !_locked && !fixed,
      maxLength: max, keyboardType: numeric ? TextInputType.number : TextInputType.text,
      onChanged: change, decoration: InputDecoration(labelText: label,
        border: const OutlineInputBorder(), counterText: '')),
  );
  Future<void> _upload(ValueChanged<String> apply) async {
    if (_locked || !widget.imagesEnabled) return;
    setState(() { _uploading = true; });
    try {
      final key = await CatalogImages.pickAndUpload(widget.api, widget.token);
      if (mounted && key != null) {
        setState(() => apply(key));
        tandoToast(context, 'Đã chọn ảnh.');
      }
    } catch (error) {
      if (mounted) {
        tandoToast(context, authMessage(error), error: true);
      }
      if (error is AuthFailure && error.invalidSession) widget.sessionError(error);
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }
  Widget _galleryEditor(List<String> keys)=>Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
    Text('Ảnh chi tiết (${keys.length}/12)'),
    Wrap(spacing:8,runSpacing:6,children:[for(final key in keys) Column(mainAxisSize:MainAxisSize.min,children:[
      CatalogImage(imageKey:key,size:64),
      IconButton(tooltip:'Bỏ ảnh chi tiết',onPressed:_locked?null:()=>setState(()=>keys.remove(key)),icon:const Icon(Icons.close)),
    ])]),
    TextButton.icon(onPressed:_locked||!widget.imagesEnabled||keys.length>=12?null:()=>_upload((key){if(!keys.contains(key))keys.add(key);}),
      icon:const Icon(Icons.add_photo_alternate_outlined),label:const Text('Thêm ảnh chi tiết')),
  ]);
  Widget _photo(String? key, ValueChanged<String> apply, VoidCallback clear) => Row(children: [
    CatalogImage(imageKey: key, size: 64),
    const SizedBox(width: 8),
    Expanded(child: TextButton.icon(onPressed: _locked || !widget.imagesEnabled ? null : () => _upload(apply),
      icon: const Icon(Icons.add_photo_alternate_outlined), label: const Text('Chọn ảnh'))),
    if (key != null) IconButton(tooltip: 'Bỏ ảnh', onPressed: _locked ? null : () => setState(clear),
      icon: const Icon(Icons.close)),
  ]);
  Future<void> _save() async {
    if (_locked) return;
    if (_group == null) { tandoToast(context, 'Chọn hoặc tạo danh mục trước khi lưu sản phẩm.', error: true); return; }
    final price = int.tryParse(_price.text.trim());
    if (price == null || price < 0 || [_name, _unit].any((c) => c.text.trim().isEmpty) ||
        (widget.product == null && _sku.text.trim().isEmpty) ||
        (_variants.isNotEmpty && _first.text.trim().isEmpty)) {
      tandoToast(context, 'Vui lòng nhập đủ tên, mã sản phẩm, đơn vị, giá và tên phân loại.', error: true); return;
    }
    List<Map<String, Object?>> variants;
    try { variants = _variants.map((v) => v.data(_two)).toList(); }
    catch (_) { tandoToast(context, 'Kiểm tra mã, tên và giá từng phân loại.', error: true); return; }
    setState(() { _busy = true; });
    try {
      final existing = widget.product;
      await widget.call(existing == null ? 'products' : 'products/${itemId(existing)}',
        method: existing == null ? 'POST' : 'PUT', body: {
          'groupId': _group, 'sku': existing == null ? _sku.text.trim() : existing['sku'],
          'name': _name.text.trim(), 'unit': _unit.text.trim(),
          'priceVnd': price, 'description': _desc.text.trim(), 'active': _active, 'imageKey': _imageKey,
          'retailEnabled':!_notebook&&_retailEnabled,'galleryKeys':_gallery,
          'optionName1': variants.isEmpty ? null : _first.text.trim(),
          'optionName2': variants.isEmpty || !_two ? null : _second.text.trim(),
          'variants': variants,
        });
      if (mounted) Navigator.pop(context, true);
    } catch (error) {
      if (mounted) {
        setState(() => _busy = false);
        tandoToast(context, authMessage(error), error: true);
      }
      if (error is AuthFailure && error.invalidSession) widget.sessionError(error);
    }
  }
  @override
  Widget build(BuildContext context) => PopScope(canPop: !_locked, child: AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
    title: Text(widget.product == null ? 'Thêm sản phẩm' : 'Sửa sản phẩm'),
    content: SizedBox(width: 520, child: SingleChildScrollView(child: Column(
      mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        DropdownButtonFormField<String>(key: ValueKey(_group), initialValue: _group, isExpanded: true,
          decoration: const InputDecoration(labelText: 'Danh mục'),
          items: [for (final g in _groups) DropdownMenuItem(value: itemId(g),
            child: Text(asText(g['name']), overflow: TextOverflow.ellipsis))],
          onChanged: _locked ? null : (v) { if (v != null) setState(() => _group = v); }),
        if (_groups.isEmpty) const Text('Chưa có danh mục. Tạo danh mục mới để lưu sản phẩm.'),
        TextButton.icon(onPressed: _locked ? null : _createGroup, icon: const Icon(Icons.create_new_folder_outlined),
          label: const Text('Tạo danh mục mới')),
        if(widget.product!=null) ...[
          OutlinedButton.icon(onPressed:_locked?null:()=>showDialog<void>(context:context,barrierDismissible:false,
            builder:(_)=>AdminPackDialog(product:widget.product!,call:widget.call,sessionError:widget.sessionError)),
            icon:const Icon(Icons.inventory_2_outlined),label:const Text('Quy cách lẻ / thùng')),
          const Text('Quản lý theo dữ liệu sản phẩm đã lưu.'),
        ],
        const SizedBox(height: 8),
        _input(_sku, internalCatalogSku(widget.product?['sku']) ? 'Mã nhóm nội bộ' : 'Mã sản phẩm',
          64, fixed: widget.product != null),
        _input(_name, 'Tên sản phẩm', 160),
        CompactPair(first:_input(_unit, 'Đơn vị tính', 40),
          second:_input(_price, 'Giá mặc định (đ)', 13, numeric: true)),
        _input(_desc, 'Mô tả', 1000),
        _photo(_imageKey, (key) => _imageKey = key, () => _imageKey = null),
        _galleryEditor(_gallery),
        if(_notebook) const Text('Tập Vở chỉ bán thùng. SKU gốc dùng để liên kết quy cách.')
        else SwitchListTile(title:const Text('Cho phép bán lẻ'),value:_retailEnabled,
          onChanged:_locked?null:(v)=>setState(()=>_retailEnabled=v)),
        SwitchListTile(title: const Text('Đang kinh doanh'), value: _active,
          onChanged: _locked ? null : (v) => setState(() => _active = v)),
        const Divider(),
        Text('Phân loại sản phẩm',style:Theme.of(context).textTheme.titleSmall),
        const Text('Giá riêng để trống: dùng giá chung.'),
        const SizedBox(height:8),
        if (_variants.isNotEmpty) ...[
          CompactPair(first:_input(_first,'Thuộc tính 1',40,fixed:_fixedOptions),
            second:_input(_second,'Thuộc tính 2',40,fixed:_fixedOptions,change:(_)=>setState(() {}))),
        ],
        for (final v in _variants) Card(key: ObjectKey(v), child: Padding(padding: const EdgeInsets.all(8),
          child: Column(children: [
            CompactPair(first:_input(v.sku,'Mã phân loại',64,fixed:v.id!=null),
              second:_input(v.price,'Giá riêng (đ)',13,numeric:true)),
            if(_two)CompactPair(first:_input(v.first,'Lựa chọn 1',60,fixed:v.id!=null),
              second:_input(v.second,'Lựa chọn 2',60,fixed:v.id!=null))
            else _input(v.first,'Lựa chọn 1',60,fixed:v.id!=null),
            _photo(v.imageKey, (key) => v.imageKey = key, () => v.imageKey = null),
            _galleryEditor(v.galleryKeys),
            SwitchListTile(title: const Text('Đang bán'), value: v.active,
              onChanged: _locked ? null : (value) => setState(() => v.active = value)),
            if (v.id == null) TextButton(onPressed: _locked ? null : () {
              setState(() => _variants.remove(v));
              // Controllers are disposed after the removed field leaves the tree.
              WidgetsBinding.instance.addPostFrameCallback((_) => v.dispose());
            }, child: const Text('Bỏ phân loại mới')),
          ]),
        )),
        TextButton.icon(onPressed: _locked || _variants.length >= 40 ? null : () =>
          setState(() => _variants.add(_VariantDraft())), icon: const Icon(Icons.add),
          label: const Text('Thêm phân loại')),
          if (_locked) const LinearProgressIndicator(),
      ],
    ))),
    actions: [TextButton(onPressed: _locked ? null : () => Navigator.pop(context), child: const Text('Hủy')),
      FilledButton(onPressed: _locked ? null : _save, child: const Text('Lưu sản phẩm'))],
  ));
}

class ProductCartDialog extends StatefulWidget {
  const ProductCartDialog({super.key, required this.product, required this.onAdd, required this.sessionError,
    this.onDraft,this.draftOnly=false});
  final Map<String,dynamic> product;
  final Future<void> Function(List<Map<String,Object?>>) onAdd;
  final Future<void> Function(List<Map<String,Object?>>)? onDraft;
  final bool draftOnly;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<ProductCartDialog> createState() => _ProductCartDialogState();
}
class _ProductCartDialogState extends State<ProductCartDialog> {
  final Map<(String,String?),int> quantities = {};
  bool busy = false;
  bool get variants => widget.product['hasVariants'] == true;
  bool get canOrder => !widget.draftOnly && widget.product['sellableAvailable']!=false && widget.product['minPriceVnd'] is int;
  bool get canDraft => widget.onDraft!=null && (canOrder || widget.draftOnly);
  void change((String,String?) id, int delta) {
    setState(() {
      final next = (quantities[id] ?? 0) + delta;
      if (next >= 0 && next <= 999) quantities[id] = next;
    });
  }
  Future<void> add({bool draft=false}) async {
    if (busy || (draft ? !canDraft : !canOrder)) return;
    setState(() => busy = true);
    try {
      await (draft?widget.onDraft!:widget.onAdd)([
        for (final entry in quantities.entries)
          if (entry.value > 0) {'productId': entry.key.$1,
            'variantId': entry.key.$2, 'quantity': entry.value},
      ]);
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (!mounted) return;
      setState(() => busy = false);
      tandoToast(context, authMessage(e), error: true);
      if (e is AuthFailure && e.invalidSession) {
        Navigator.pop(context);
        widget.sessionError(e);
      }
    }
  }
  Widget quantity((String,String?) id, String label, Object? price, {String packNote = '',String? unit}) => Column(
    crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(label, style: Theme.of(context).textTheme.titleSmall),
      if (packNote.isNotEmpty) catalogPackHint(context, packNote),
      if(canOrder||canDraft) Row(children: [
        Expanded(child: Text(price==null?'Giá khi kết nối':unit==null?money(price):'${money(price)} / $unit', style: catalogPriceStyle(context))),
        IconButton(tooltip: 'Giảm số lượng', onPressed: busy || (quantities[id] ?? 0) == 0 ? null : () => change(id,-1),
          icon: const Icon(Icons.remove_circle_outline)),
        Text('${quantities[id] ?? 0}'),
        IconButton(tooltip: 'Tăng số lượng', onPressed: busy || (quantities[id] ?? 0) >= 999 ? null : () => change(id,1),
          icon: const Icon(Icons.add_circle_outline)),
      ]),
    ]);
  Widget packQuantity(Map<String,dynamic> pack)=>quantity(
    (itemId({'id':pack['productId']}),null),
    '${pack['unit']} · ${pack['sku']}',pack['priceVnd'],unit:asText(pack['unit']),
    packNote:'1 ${pack['unit']} = ${pack['unitsPerCarton']} ${widget.product['unit']}');
  @override
  Widget build(BuildContext context) {
    final p = widget.product;
    final options = variants ? rows(p['variants']) : <Map<String,dynamic>>[];
    final packs=catalogPackRows(p);
    return PopScope(canPop: !busy, child: AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
      title: Text(asText(p['name'])),
      content: SizedBox(width: 420, child: SingleChildScrollView(child: Column(
        mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Center(child: CatalogImage(imageKey: p['imageKey'], size: 180)),
          Text(priceRange(p), style: catalogPriceStyle(context, base: Theme.of(context).textTheme.titleLarge)),
          Text('Đơn vị bán: ${catalogSaleUnit(p)}'),
          if(widget.draftOnly) const Text('Mất kết nối · Giá khi kết nối lại.'),
          if (catalogPackNote(p).isNotEmpty) catalogPackHint(context, catalogPackNote(p)),
          if (catalogDescription(p).isNotEmpty) Text(catalogDescription(p)),
          const Divider(),
          if (variants) ...[
            Text([p['optionName1'],p['optionName2']].whereType<String>().join(' / ')),
            for (final v in options) ...[
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                CatalogImage(imageKey: v['imageKey'] ?? p['imageKey'], size: 48),
                const SizedBox(width: 8),
                Expanded(child: Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
                  if(catalogRetailOrderable(p,v)) quantity((itemId(p),itemId(v)), [v['value1'],v['value2'],v['sku']]
                    .map(asText).where((s) => s.isNotEmpty).join(' · '),v['priceVnd'],unit:asText(p['unit']),
                    packNote: catalogPackNote(p, v['sku']))
                  else Text([v['value1'],v['value2']].map(asText).where((s)=>s.isNotEmpty).join(' · ')),
                  for(final pack in packs.where((x)=>x['baseVariantId']==v['id']))
                    packQuantity(pack),
                ])),
              ]),
              const Divider(),
            ],
          ] else ...[
            if(catalogRetailOrderable(p)) quantity((itemId(p),null), 'Mã sản phẩm: ${asText(p['sku'])}', p['priceVnd'],unit:asText(p['unit'])),
            for(final pack in packs)packQuantity(pack),
          ],
          if (busy) const LinearProgressIndicator(),
        ],
      ))),
      actions: [
        TextButton(onPressed: busy ? null : () => Navigator.pop(context), child: const Text('Đóng')),
        if(canDraft) OutlinedButton(onPressed:busy||!quantities.values.any((q)=>q>0)?null:()=>add(draft:true),
          child:const Text('Lưu nháp')),
        if(canOrder) FilledButton(onPressed: busy || !quantities.values.any((q) => q > 0) ? null : ()=>add(),
          child: const Text('Thêm vào giỏ')),
      ],
    ));
  }
}
).hasMatch(_code.text.trim().toUpperCase())) {
      tandoToast(context, 'Kiểm tra nhóm lớn, mã, tên và thứ tự danh mục.', error: true); return;
    }
    setState(() { _busy = true; });
    try {
      final existing = widget.group;
      final reply = await widget.call(existing == null ? 'groups' : 'groups/${itemId(existing)}',
        method: existing == null ? 'POST' : 'PUT', body: {
          'name': _name.text.trim(), 'active': _active, 'sortOrder': sort,
        });
      final saved = row(reply.data['group']);
      itemId(saved);
      if (mounted) Navigator.pop(context, saved);
    } catch (error) {
      if (mounted) {
        setState(() => _busy = false);
        tandoToast(context, authMessage(error), error: true);
      }
      if (error is AuthFailure && error.invalidSession) widget.sessionError(error);
    }
  }
  @override
  Widget build(BuildContext context) => PopScope(canPop: !_busy, child: AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
    title: Text(widget.group == null ? 'Thêm danh mục' : 'Sửa danh mục'),
    content: SizedBox(width:420,child:SingleChildScrollView(child: Column(mainAxisSize: MainAxisSize.min, children: [
      CompactPair(firstFlex:2,secondFlex:1,
        first:TextField(controller:_name,enabled:!_busy,maxLength:120,
          decoration:const InputDecoration(labelText:'Tên danh mục',counterText:'')),
        second:TextField(controller:_sort,enabled:!_busy,keyboardType:TextInputType.number,
          decoration:const InputDecoration(labelText:'Thứ tự'))),
      SwitchListTile(title: const Text('Đang kinh doanh'), value: _active,
        onChanged: _busy ? null : (v) => setState(() => _active = v)),
      if (_busy) const LinearProgressIndicator(),
    ]))),
    actions: [TextButton(onPressed: _busy ? null : () => Navigator.pop(context), child: const Text('Hủy')),
      FilledButton(onPressed: _busy ? null : _save, child: const Text('Lưu'))],
  ));
}

class _VariantDraft {
  _VariantDraft([Map<String, dynamic>? source]) :
    id = source?['id'] as String?,
    sku = TextEditingController(text: asText(source?['sku'])),
    first = TextEditingController(text: asText(source?['value1'])),
    second = TextEditingController(text: asText(source?['value2'])),
    price = TextEditingController(text: asText(source?['priceOverrideVnd'])),
    imageKey = source?['imageKey'] as String?,
    active = source?['active'] != false;
  final String? id;
  final TextEditingController sku, first, second, price;
  String? imageKey;
  bool active;
  void dispose() { sku.dispose(); first.dispose(); second.dispose(); price.dispose(); }
  Map<String, Object?> data(bool two) {
    final override = price.text.trim().isEmpty ? null : int.tryParse(price.text.trim());
    if (sku.text.trim().isEmpty || first.text.trim().isEmpty ||
        (two && second.text.trim().isEmpty) ||
        (price.text.trim().isNotEmpty && (override == null || override < 0))) {
      throw const FormatException('variant');
    }
    return {if (id != null) 'id': id, 'sku': sku.text.trim(), 'value1': first.text.trim(),
      'value2': two ? second.text.trim() : '', 'priceOverrideVnd': override, 'active': active,
      'imageKey': imageKey};
  }
}

class _ProductEditor extends StatefulWidget {
  const _ProductEditor({required this.product, required this.groups, required this.call, required this.sessionError,
    required this.token, required this.api, required this.imagesEnabled, this.preferredGroup});
  final Map<String, dynamic>? product;
  final List<Map<String, dynamic>> groups;
  final String? preferredGroup;
  final String token;
  final AuthApi api;
  final bool imagesEnabled;
  final CatalogCall call;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_ProductEditor> createState() => _ProductEditorState();
}
class _ProductEditorState extends State<_ProductEditor> {
  late final _sku = TextEditingController(text: asText(widget.product?['sku']));
  late final _name = TextEditingController(text: asText(widget.product?['name']));
  late final _unit = TextEditingController(text: asText(widget.product?['unit']));
  late final _price = TextEditingController(text: asText(widget.product?['priceVnd']));
  late final _desc = TextEditingController(text: asText(widget.product?['description']));
  late final _first = TextEditingController(text: asText(widget.product?['optionName1']));
  late final _second = TextEditingController(text: asText(widget.product?['optionName2']));
  late final List<Map<String,dynamic>> _groups = List.of(widget.groups);
  late String? _group = _initialGroup();
  String? _initialGroup() {
    final wanted = widget.product?['groupId'] ?? widget.preferredGroup;
    if (_groups.any((g) => itemId(g) == wanted)) return wanted as String;
    return _groups.isEmpty ? null : itemId(_groups.first);
  }
  Future<void> _createGroup() async {
    if (_locked) return;
    final group = await showDialog<Map<String,dynamic>>(context: context, barrierDismissible: false,
      builder: (_) => _GroupEditor(group: null, call: widget.call, sessionError: widget.sessionError));
    if (!mounted || group == null) return;
    final id = itemId(group);
    setState(() {
      _groups.removeWhere((g) => itemId(g) == id);
      _groups.add(group); _group = id;
    });
  }
  late bool _active = widget.product?['active'] != false;
  late String? _imageKey = widget.product?['imageKey'] as String?;
  bool _uploading = false;
  bool get _locked => _busy || _uploading;
  late final List<_VariantDraft> _variants = [
    for (final v in rows(widget.product?['variants'] ?? [])) _VariantDraft(v),
  ];
  bool _busy = false;
  bool get _fixedOptions => _variants.any((v) => v.id != null);
  bool get _two => _second.text.trim().isNotEmpty;
  @override
  void dispose() {
    for (final c in [_sku, _name, _unit, _price, _desc, _first, _second]) { c.dispose(); }
    for (final v in _variants) { v.dispose(); }
    super.dispose();
  }
  Widget _input(TextEditingController c, String label, int max,
    {bool numeric = false, bool fixed = false, ValueChanged<String>? change}) => Padding(
    padding: const EdgeInsets.only(bottom: 12), child: TextField(controller: c, enabled: !_locked && !fixed,
      maxLength: max, keyboardType: numeric ? TextInputType.number : TextInputType.text,
      onChanged: change, decoration: InputDecoration(labelText: label,
        border: const OutlineInputBorder(), counterText: '')),
  );
  Future<void> _upload(ValueChanged<String> apply) async {
    if (_locked || !widget.imagesEnabled) return;
    setState(() { _uploading = true; });
    try {
      final key = await CatalogImages.pickAndUpload(widget.api, widget.token);
      if (mounted && key != null) {
        setState(() => apply(key));
        tandoToast(context, 'Đã chọn ảnh.');
      }
    } catch (error) {
      if (mounted) {
        tandoToast(context, authMessage(error), error: true);
      }
      if (error is AuthFailure && error.invalidSession) widget.sessionError(error);
    } finally {
      if (mounted) setState(() => _uploading = false);
    }
  }
  Widget _photo(String? key, ValueChanged<String> apply, VoidCallback clear) => Row(children: [
    CatalogImage(imageKey: key, size: 64),
    const SizedBox(width: 8),
    Expanded(child: TextButton.icon(onPressed: _locked || !widget.imagesEnabled ? null : () => _upload(apply),
      icon: const Icon(Icons.add_photo_alternate_outlined), label: const Text('Chọn ảnh'))),
    if (key != null) IconButton(tooltip: 'Bỏ ảnh', onPressed: _locked ? null : () => setState(clear),
      icon: const Icon(Icons.close)),
  ]);
  Future<void> _save() async {
    if (_locked) return;
    if (_group == null) { tandoToast(context, 'Chọn hoặc tạo danh mục trước khi lưu sản phẩm.', error: true); return; }
    final price = int.tryParse(_price.text.trim());
    if (price == null || price < 0 || [_name, _unit].any((c) => c.text.trim().isEmpty) ||
        (widget.product == null && _sku.text.trim().isEmpty) ||
        (_variants.isNotEmpty && _first.text.trim().isEmpty)) {
      tandoToast(context, 'Vui lòng nhập đủ tên, mã sản phẩm, đơn vị, giá và tên phân loại.', error: true); return;
    }
    List<Map<String, Object?>> variants;
    try { variants = _variants.map((v) => v.data(_two)).toList(); }
    catch (_) { tandoToast(context, 'Kiểm tra mã, tên và giá từng phân loại.', error: true); return; }
    setState(() { _busy = true; });
    try {
      final existing = widget.product;
      await widget.call(existing == null ? 'products' : 'products/${itemId(existing)}',
        method: existing == null ? 'POST' : 'PUT', body: {
          'groupId': _group, 'sku': existing == null ? _sku.text.trim() : existing['sku'],
          'name': _name.text.trim(), 'unit': _unit.text.trim(),
          'priceVnd': price, 'description': _desc.text.trim(), 'active': _active, 'imageKey': _imageKey,
          'optionName1': variants.isEmpty ? null : _first.text.trim(),
          'optionName2': variants.isEmpty || !_two ? null : _second.text.trim(),
          'variants': variants,
        });
      if (mounted) Navigator.pop(context, true);
    } catch (error) {
      if (mounted) {
        setState(() => _busy = false);
        tandoToast(context, authMessage(error), error: true);
      }
      if (error is AuthFailure && error.invalidSession) widget.sessionError(error);
    }
  }
  @override
  Widget build(BuildContext context) => PopScope(canPop: !_locked, child: AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
    title: Text(widget.product == null ? 'Thêm sản phẩm' : 'Sửa sản phẩm'),
    content: SizedBox(width: 520, child: SingleChildScrollView(child: Column(
      mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        DropdownButtonFormField<String>(key: ValueKey(_group), initialValue: _group, isExpanded: true,
          decoration: const InputDecoration(labelText: 'Danh mục'),
          items: [for (final g in _groups) DropdownMenuItem(value: itemId(g),
            child: Text(asText(g['name']), overflow: TextOverflow.ellipsis))],
          onChanged: _locked ? null : (v) { if (v != null) setState(() => _group = v); }),
        if (_groups.isEmpty) const Text('Chưa có danh mục. Tạo danh mục mới để lưu sản phẩm.'),
        TextButton.icon(onPressed: _locked ? null : _createGroup, icon: const Icon(Icons.create_new_folder_outlined),
          label: const Text('Tạo danh mục mới')),
        if(widget.product!=null) ...[
          OutlinedButton.icon(onPressed:_locked?null:()=>showDialog<void>(context:context,barrierDismissible:false,
            builder:(_)=>AdminPackDialog(product:widget.product!,call:widget.call,sessionError:widget.sessionError)),
            icon:const Icon(Icons.inventory_2_outlined),label:const Text('Quy cách lẻ / thùng')),
          const Text('Quản lý theo dữ liệu sản phẩm đã lưu.'),
        ],
        const SizedBox(height: 8),
        _input(_sku, internalCatalogSku(widget.product?['sku']) ? 'Mã nhóm nội bộ' : 'Mã sản phẩm',
          64, fixed: widget.product != null),
        _input(_name, 'Tên sản phẩm', 160),
        CompactPair(first:_input(_unit, 'Đơn vị tính', 40),
          second:_input(_price, 'Giá mặc định (đ)', 13, numeric: true)),
        _input(_desc, 'Mô tả', 1000),
        _photo(_imageKey, (key) => _imageKey = key, () => _imageKey = null),
        SwitchListTile(title: const Text('Đang kinh doanh'), value: _active,
          onChanged: _locked ? null : (v) => setState(() => _active = v)),
        const Divider(),
        Text('Phân loại sản phẩm',style:Theme.of(context).textTheme.titleSmall),
        const Text('Giá riêng để trống: dùng giá chung.'),
        const SizedBox(height:8),
        if (_variants.isNotEmpty) ...[
          CompactPair(first:_input(_first,'Thuộc tính 1',40,fixed:_fixedOptions),
            second:_input(_second,'Thuộc tính 2',40,fixed:_fixedOptions,change:(_)=>setState(() {}))),
        ],
        for (final v in _variants) Card(key: ObjectKey(v), child: Padding(padding: const EdgeInsets.all(8),
          child: Column(children: [
            CompactPair(first:_input(v.sku,'Mã phân loại',64,fixed:v.id!=null),
              second:_input(v.price,'Giá riêng (đ)',13,numeric:true)),
            if(_two)CompactPair(first:_input(v.first,'Lựa chọn 1',60,fixed:v.id!=null),
              second:_input(v.second,'Lựa chọn 2',60,fixed:v.id!=null))
            else _input(v.first,'Lựa chọn 1',60,fixed:v.id!=null),
            _photo(v.imageKey, (key) => v.imageKey = key, () => v.imageKey = null),
            SwitchListTile(title: const Text('Đang bán'), value: v.active,
              onChanged: _locked ? null : (value) => setState(() => v.active = value)),
            if (v.id == null) TextButton(onPressed: _locked ? null : () {
              setState(() => _variants.remove(v));
              // Controllers are disposed after the removed field leaves the tree.
              WidgetsBinding.instance.addPostFrameCallback((_) => v.dispose());
            }, child: const Text('Bỏ phân loại mới')),
          ]),
        )),
        TextButton.icon(onPressed: _locked || _variants.length >= 40 ? null : () =>
          setState(() => _variants.add(_VariantDraft())), icon: const Icon(Icons.add),
          label: const Text('Thêm phân loại')),
          if (_locked) const LinearProgressIndicator(),
      ],
    ))),
    actions: [TextButton(onPressed: _locked ? null : () => Navigator.pop(context), child: const Text('Hủy')),
      FilledButton(onPressed: _locked ? null : _save, child: const Text('Lưu sản phẩm'))],
  ));
}

class ProductCartDialog extends StatefulWidget {
  const ProductCartDialog({super.key, required this.product, required this.onAdd, required this.sessionError,
    this.onDraft,this.draftOnly=false});
  final Map<String,dynamic> product;
  final Future<void> Function(List<Map<String,Object?>>) onAdd;
  final Future<void> Function(List<Map<String,Object?>>)? onDraft;
  final bool draftOnly;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<ProductCartDialog> createState() => _ProductCartDialogState();
}
class _ProductCartDialogState extends State<ProductCartDialog> {
  final Map<(String,String?),int> quantities = {};
  bool busy = false;
  bool get variants => widget.product['hasVariants'] == true;
  bool get canOrder => !widget.draftOnly && widget.product['minPriceVnd'] is int;
  bool get canDraft => widget.onDraft!=null && (canOrder || widget.draftOnly);
  void change((String,String?) id, int delta) {
    setState(() {
      final next = (quantities[id] ?? 0) + delta;
      if (next >= 0 && next <= 999) quantities[id] = next;
    });
  }
  Future<void> add({bool draft=false}) async {
    if (busy || (draft ? !canDraft : !canOrder)) return;
    setState(() => busy = true);
    try {
      await (draft?widget.onDraft!:widget.onAdd)([
        for (final entry in quantities.entries)
          if (entry.value > 0) {'productId': entry.key.$1,
            'variantId': entry.key.$2, 'quantity': entry.value},
      ]);
      if (mounted) Navigator.pop(context);
    } catch (e) {
      if (!mounted) return;
      setState(() => busy = false);
      tandoToast(context, authMessage(e), error: true);
      if (e is AuthFailure && e.invalidSession) {
        Navigator.pop(context);
        widget.sessionError(e);
      }
    }
  }
  Widget quantity((String,String?) id, String label, Object? price, {String packNote = '',String? unit}) => Column(
    crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(label, style: Theme.of(context).textTheme.titleSmall),
      if (packNote.isNotEmpty) catalogPackHint(context, packNote),
      if(canOrder||canDraft) Row(children: [
        Expanded(child: Text(price==null?'Giá khi kết nối':unit==null?money(price):'${money(price)} / $unit', style: catalogPriceStyle(context))),
        IconButton(tooltip: 'Giảm số lượng', onPressed: busy || (quantities[id] ?? 0) == 0 ? null : () => change(id,-1),
          icon: const Icon(Icons.remove_circle_outline)),
        Text('${quantities[id] ?? 0}'),
        IconButton(tooltip: 'Tăng số lượng', onPressed: busy || (quantities[id] ?? 0) >= 999 ? null : () => change(id,1),
          icon: const Icon(Icons.add_circle_outline)),
      ]),
    ]);
  Widget packQuantity(Map<String,dynamic> pack)=>quantity(
    (itemId({'id':pack['productId']}),null),
    '${pack['unit']} · ${pack['sku']}',pack['priceVnd'],unit:asText(pack['unit']),
    packNote:'1 ${pack['unit']} = ${pack['unitsPerCarton']} ${widget.product['unit']}');
  @override
  Widget build(BuildContext context) {
    final p = widget.product;
    final options = variants ? rows(p['variants']) : <Map<String,dynamic>>[];
    final packs=catalogPackRows(p);
    return PopScope(canPop: !busy, child: AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
      title: Text(asText(p['name'])),
      content: SizedBox(width: 420, child: SingleChildScrollView(child: Column(
        mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.start, children: [
          Center(child: CatalogImage(imageKey: p['imageKey'], size: 180)),
          Text(priceRange(p), style: catalogPriceStyle(context, base: Theme.of(context).textTheme.titleLarge)),
          Text('Đơn vị bán: ${catalogSaleUnit(p)}'),
          if(widget.draftOnly) const Text('Mất kết nối · Giá khi kết nối lại.'),
          if (catalogPackNote(p).isNotEmpty) catalogPackHint(context, catalogPackNote(p)),
          if (catalogDescription(p).isNotEmpty) Text(catalogDescription(p)),
          const Divider(),
          if (variants) ...[
            Text([p['optionName1'],p['optionName2']].whereType<String>().join(' / ')),
            for (final v in options) ...[
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                CatalogImage(imageKey: v['imageKey'] ?? p['imageKey'], size: 48),
                const SizedBox(width: 8),
                Expanded(child: Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
                  quantity((itemId(p),itemId(v)), [v['value1'],v['value2'],v['sku']]
                    .map(asText).where((s) => s.isNotEmpty).join(' · '),v['priceVnd'],unit:asText(p['unit']),
                    packNote: catalogPackNote(p, v['sku'])),
                  for(final pack in packs.where((x)=>x['baseVariantId']==v['id']))
                    packQuantity(pack),
                ])),
              ]),
              const Divider(),
            ],
          ] else ...[
            quantity((itemId(p),null), 'Mã sản phẩm: ${asText(p['sku'])}', p['priceVnd'],unit:asText(p['unit'])),
            for(final pack in packs)packQuantity(pack),
          ],
          if (busy) const LinearProgressIndicator(),
        ],
      ))),
      actions: [
        TextButton(onPressed: busy ? null : () => Navigator.pop(context), child: const Text('Đóng')),
        if(canDraft) OutlinedButton(onPressed:busy||!quantities.values.any((q)=>q>0)?null:()=>add(draft:true),
          child:const Text('Lưu nháp')),
        if(canOrder) FilledButton(onPressed: busy || !quantities.values.any((q) => q > 0) ? null : ()=>add(),
          child: const Text('Thêm vào giỏ')),
      ],
    ));
  }
}
