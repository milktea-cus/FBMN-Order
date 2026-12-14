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

// Base-unit reference and pack prices are separate dimensions. Never reuse
// the legacy carton fallback as another base-unit price.
String catalogUnitRange(Map<String,dynamic> p){
  final explicit=p.containsKey('minUnitPriceVnd')||p.containsKey('maxUnitPriceVnd');
  final min=explicit?p['minUnitPriceVnd']:catalogRetailOrderable(p)?p['minPriceVnd']:null;
  final max=explicit?p['maxUnitPriceVnd']:catalogRetailOrderable(p)?p['maxPriceVnd']:null;
  if(min is! int||max is! int)return '';
  return min==max?money(min):'${money(min)} – ${money(max)}';
}
String catalogDisplayPrices(Map<String,dynamic> p,{bool matchVariant=false}){
  final base=matchVariant&&p['matchedPriceVnd'] is int&&catalogRetailOrderable(p)
    ?money(p['matchedPriceVnd']):catalogUnitRange(p);
  final pack=packPriceLabel(p);
  return [if(base.isNotEmpty)'${catalogRetailOrderable(p)?'':'Tham khảo: '}$base / ${asText(p['unit'])}',if(pack.isNotEmpty)pack,
    if(base.isEmpty&&pack.isEmpty)p['offlinePriceHidden']==true?'Giá khi kết nối':'Chờ duyệt xem giá'].join('\n');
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
    try {
      product = row((await _call('products/${itemId(summary)}')).data['product']);
      final baseId=product['packBaseProductId'];
      if(widget.admin&&!widget.readOnly&&baseId!=null){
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
      await _editProduct(product);
    } else if (widget.onAdd != null) {
      final detail = product;
      await showProductSheet(context, product: detail, onAdd: widget.onAdd!,
          onDraft: _offline==null||_manager?.canViewPrice==false?null:(items)=>_saveDraft(detail,items), draftOnly:draftOnly,
          customerLayout:!widget.admin,sessionError: widget.sessionError);
    } else {
      final detail = product;
      await showProductSheet(context, product: detail,customerLayout:!widget.admin, sessionError: widget.sessionError);
    }
  }

  Future<void> _editGroup(Map<String, dynamic>? group) async {
    final saved = await showDialog<Map<String,dynamic>>(context: context, barrierDismissible: false, builder: (_) =>
      _GroupEditor(group: group, call: _call, sessionError: widget.sessionError,
        api:widget.api,token:widget.token,imagesEnabled:supportsNativeAuth(widget.api)));
    if (mounted) {
      if(saved!=null)tandoToast(context, 'Đã lưu danh mục.');
      // The editor may have reconciled a conflict before being cancelled.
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
  Widget _photoGrid() => Center(child:ConstrainedBox(constraints:const BoxConstraints(maxWidth:640),child:LayoutBuilder(builder: (context, constraints) {
    const inset = 12.0, gap = 10.0;
    final width = ((constraints.maxWidth - 2 * inset - gap) / 2).clamp(1.0, double.infinity).toDouble();
    final theme = Theme.of(context);
    final nameStyle = (theme.textTheme.titleSmall ?? const TextStyle(fontSize: 14))
      .copyWith(fontWeight: FontWeight.w600, height: 1.25);
    final priceStyle = catalogPriceStyle(context).copyWith(height: 1.25);
    final unitStyle = (theme.textTheme.bodySmall ?? const TextStyle(fontSize: 12))
      .copyWith(color: theme.colorScheme.onSurfaceVariant, height: 1.25);
    // Measure only the visible row's two products. Keep the portrait photo and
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
      textHeight(catalogDisplayPrices(p), priceStyle, 8) + 18 +
      (quickSkuLabel(p).isEmpty ? 0 : textHeight(quickSkuLabel(p), unitStyle, 1)+4);
    Widget card(Map<String,dynamic> p) => Card(
      key: ValueKey('catalog-card-${itemId(p)}'), margin: EdgeInsets.zero,
      clipBehavior: Clip.antiAlias, elevation: 0,
      shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14),
        side: BorderSide(color: theme.colorScheme.outlineVariant)),
      child: InkWell(onTap: _blocked ? null : () => _open(p), child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          AspectRatio(aspectRatio: 3 / 4, child: CatalogImage(
            key: ValueKey('catalog-preview-${itemId(p)}'), imageKey: p['imageKey'], size: width)),
          Expanded(child: Padding(padding: const EdgeInsets.fromLTRB(9, 7, 9, 7),
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(asText(p['name']), style: nameStyle, maxLines: 2, overflow: TextOverflow.ellipsis),
              const SizedBox(height: 4),
              Text(catalogDisplayPrices(p), style: priceStyle, maxLines: 8, overflow: TextOverflow.ellipsis),
              if(quickSkuLabel(p).isNotEmpty)...[
                const SizedBox(height:4),
                Text(quickSkuLabel(p),style:unitStyle,maxLines:1,overflow:TextOverflow.ellipsis),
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
            final extent = width * 4 / 3 + (a > b ? a : b);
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
  })));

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
            for (final g in _visibleGroups) DropdownMenuItem(value: itemId(g), child: CategoryLabel(
              label:_groupLabel(g),iconKey:g['iconKey'],line:g['line'])),
          ],
          onChanged: _busy ? null : (value) => _changeGroup(value == '' ? null : value),
        )),
      ],
    ));
  }

  String _groupLabel(Map<String,dynamic> g)=>
    '${g['code']==null?'':'${g['code']} · '}${asText(g['name'])}${g['active']==false?' (Ngừng bán)':''}';

  Future<void> _pickAdminGroup() async {
    var draft=_visibleGroup;
    final groups=_visibleGroups.toList(growable:false);
    final picked=await showModalBottomSheet<String>(context:context,isScrollControlled:true,
      useSafeArea:true,constraints:const BoxConstraints(maxWidth:640),
      builder:(ctx)=>StatefulBuilder(builder:(ctx,update)=>CompactFilterSheet(
        title:'Lọc sản phẩm',
        child:DropdownButtonFormField<String>(key:ValueKey(draft),initialValue:draft,isExpanded:true,
          decoration:const InputDecoration(labelText:'Danh mục'),
          items:[
            const DropdownMenuItem(value:'',child:Text('Tất cả')),
            for(final g in groups)DropdownMenuItem(value:itemId(g),child:CategoryLabel(
              label:_groupLabel(g),iconKey:g['iconKey'],line:g['line'])),
          ],
          onChanged:(v){if(v!=null)update(()=>draft=v);}),
        onReset:()=>update(()=>draft=''),
        onApply:()=>Navigator.pop(ctx,draft),
      )));
    if(!mounted||picked==null||picked==_visibleGroup)return;
    if(picked.isNotEmpty&&!_visibleGroups.any((g)=>itemId(g)==picked))return;
    _changeGroup(picked.isEmpty?null:picked);
  }

  void _changeLine(String? line){
    if(_line==line)return;
    setState((){_line=line;_group=null;_products=[];_next=null;_pages=1;});
    _queueSearch(immediate:true);
  }

  Widget _adminControls(BuildContext context){
    final scheme=Theme.of(context).colorScheme;
    final selected=_visibleGroups.where((g)=>itemId(g)==_visibleGroup).firstOrNull;
    return Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
      CompactAdminToolbar(
        search:CatalogSearchField(controller:_query,enabled:!_busy||_reading,compact:true,
          onChanged:(_)=>_queueSearch(),onSubmit:()=>_queueSearch(immediate:true)),
        actions:[
          CompactAdminAction(label:'Lọc sản phẩm',icon:Icons.tune,active:selected!=null,
            onPressed:_busy?null:_pickAdminGroup),
          if(!widget.readOnly)...[
            CompactAdminAction(label:'Thêm sản phẩm',icon:Icons.add,primary:true,
              onPressed:_busy?null:()=>_editProduct(null)),
            SizedBox.square(dimension:48,child:PopupMenuButton<String>(
              tooltip:'Thao tác sản phẩm',enabled:!_busy,icon:const Icon(Icons.more_vert),
              onSelected:(value){
                if(!mounted||_busy||widget.readOnly)return;
                if(value=='addGroup'){unawaited(_editGroup(null));}
                else if(value=='editGroup'){
                  final group=_visibleGroups.where((g)=>itemId(g)==_visibleGroup).firstOrNull;
                  if(group!=null)unawaited(_editGroup(group));
                }else if(value=='importCatalog'){unawaited(_importPrices(catalog:true));}
                else if(value=='importPrices'){unawaited(_importPrices());}
              },
              itemBuilder:(_)=>[
                const PopupMenuItem(value:'addGroup',child:Text('Thêm danh mục')),
                PopupMenuItem(value:'editGroup',enabled:selected!=null,child:const Text('Sửa danh mục đang chọn')),
                const PopupMenuDivider(),
                const PopupMenuItem(value:'importCatalog',child:Text('Nhập danh mục Excel (CSV)')),
                const PopupMenuItem(value:'importPrices',child:Text('Nhập bảng giá')),
              ],
            )),
          ],
        ]),
      if(_groups.any((g)=>g['line']!=null))...[
        const SizedBox(height:4),
        DecoratedBox(decoration:BoxDecoration(color:scheme.surfaceContainerHighest,
          borderRadius:BorderRadius.circular(10)),child:Row(children:[
          for(final entry in const <String?,String>{null:'Tất cả','NOTEBOOK':'Tập Vở','STATIONERY':'VPP'}.entries)
            Expanded(child:Semantics(selected:_line==entry.key,child:TextButton(
              onPressed:_busy?null:()=>_changeLine(entry.key),
              style:TextButton.styleFrom(
                foregroundColor:_line==entry.key?scheme.onPrimary:scheme.onSurfaceVariant,
                backgroundColor:_line==entry.key?scheme.primary:Colors.transparent,
                minimumSize:const Size(0,38),padding:const EdgeInsets.symmetric(horizontal:4,vertical:6),
                tapTargetSize:MaterialTapTargetSize.padded,
                shape:RoundedRectangleBorder(borderRadius:BorderRadius.circular(10))),
              child:Text(entry.value,maxLines:2,overflow:TextOverflow.ellipsis,textAlign:TextAlign.center)))),
        ])),
      ],
      if(selected!=null)CompactFilterSummary(label:_groupLabel(selected),
        onClear:_busy?null:()=>_changeGroup(null)),
    ]);
  }

  @override
  Widget build(BuildContext context) => Column(children: [
    Padding(padding: const EdgeInsets.fromLTRB(12, 8, 12, 4), child: widget.admin?_adminControls(context):Column(children: [
      if(_groups.any((g)=>g['line']!=null)) Wrap(spacing:8,children:[
        for(final line in const <String?,String>{null:'Tất cả','NOTEBOOK':'Tập Vở','STATIONERY':'VPP'}.entries)
          ChoiceChip(label:Text(line.value),selected:_line==line.key,onSelected:_busy?null:(_){
            setState((){_line=line.key;_group=null;_products=[];_next=null;_pages=1;});
            _queueSearch(immediate:true);
          }),
      ]),
      _catalogFilters(context),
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
            Text(catalogDisplayPrices(p,matchVariant:true),style:catalogPriceStyle(context)),
            Text([if(quickSkuLabel(p).isNotEmpty) quickSkuLabel(p),
              if(p['hasVariants']==true) 'Có phân loại'].join(' · ')),
          ]) : Text('${priceRange(p)} / ${asText(p['unit'])}\n'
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
  const _GroupEditor({required this.group, required this.call, required this.sessionError,
    required this.api,required this.token,required this.imagesEnabled});
  final Map<String, dynamic>? group;
  final CatalogCall call;
  final ValueChanged<AuthFailure> sessionError;
  final AuthApi api;
  final String token;
  final bool imagesEnabled;
  @override
  State<_GroupEditor> createState() => _GroupEditorState();
}
class _GroupEditorState extends State<_GroupEditor> {
  late final _name = TextEditingController(text: asText(widget.group?['name']));
  late final _code = TextEditingController(text: asText(widget.group?['code']));
  late String? _line = widget.group?['line'] as String?;
  late final _sort = TextEditingController(text: asText(widget.group?['sortOrder'] ?? 0));
  late bool _active = widget.group?['active'] != false;
  late String? _expectedIcon=CatalogImages.valid(widget.group?['iconKey'])?widget.group!['iconKey'] as String:null;
  late String? _iconKey=_expectedIcon;
  bool _busy = false, _reloadRequired=false;
  int _reloadSerial=0;
  String? _notice;
  Future<void> _reloadGroup() async {
    setState((){_busy=true;_reloadRequired=true;_notice=null;});
    try{
      refreshReads(widget.api,{ReadDomain.groups});
      final id=itemId(widget.group!);
      final latest=row((await widget.call('groups/$id')).data['group']);
      if(itemId(latest)!=id||!latest.containsKey('iconKey'))throw const AuthFailure('invalid_response');
      final icon=latest['iconKey'],line=latest['line'],name=latest['name'],
        code=latest['code'],sort=latest['sortOrder'],active=latest['active'];
      if((icon!=null&&!CatalogImages.valid(icon))||
        (line!=null&&!const ['NOTEBOOK','STATIONERY'].contains(line))||
        name is! String||(code!=null&&code is! String)||sort is! int||active is! bool){
        throw const AuthFailure('invalid_response');
      }
      if(!mounted)return;
      // Reset the whole draft to the authoritative group. Do not replay a
      // stale icon deletion, rename, classification or stop-sale state.
      setState((){
        _expectedIcon=icon as String?;_iconKey=_expectedIcon;
        _name.text=name;_code.text=code as String? ?? '';_sort.text=sort.toString();
        _line=line as String?;_active=active;_reloadSerial++;
        _reloadRequired=false;
        _notice='Danh mục đã thay đổi. Đã tải dữ liệu mới; kiểm tra và sửa lại trước khi lưu.';
      });
    }catch(error){
      if(mounted){
        setState(()=>_notice='Chưa tải được danh mục mới. Tải lại trước khi lưu.');
        if(error is AuthFailure&&error.invalidSession)widget.sessionError(error);
      }
    }finally{
      if(mounted)setState(()=>_busy=false);
    }
  }
  Future<void> _pickIcon() async {
    if(_busy||_reloadRequired||!widget.imagesEnabled)return;
    setState(()=>_busy=true);
    try{
      final key=await CatalogImages.pickLogoAndUpload(widget.api,widget.token);
      if(mounted&&key!=null)setState(()=>_iconKey=key);
    }catch(error){
      if(mounted)tandoToast(context,authMessage(error),error:true);
      if(error is AuthFailure&&error.invalidSession)widget.sessionError(error);
    }finally{
      if(mounted)setState(()=>_busy=false);
    }
  }
  @override
  void dispose() { _name.dispose(); _code.dispose(); _sort.dispose(); super.dispose(); }
  Future<void> _save() async {
    if(_busy||_reloadRequired)return;
    final sort = int.tryParse(_sort.text);
    if (_name.text.trim().isEmpty || sort == null || sort < 0 || _line==null ||
        !RegExp(r'^[A-Z0-9][A-Z0-9._-]{0,31}$').hasMatch(_code.text.trim().toUpperCase())) {
      tandoToast(context, 'Kiểm tra nhóm lớn, mã, tên và thứ tự danh mục.', error: true); return;
    }
    setState(() { _busy = true; });
    try {
      final existing = widget.group;
      final reply = await widget.call(existing == null ? 'groups' : 'groups/${itemId(existing)}',
        method: existing == null ? 'POST' : 'PUT', body: {
          'name': _name.text.trim(), 'code':_code.text.trim().toUpperCase(), 'line':_line, 'active': _active, 'sortOrder': sort,
          if(_iconKey!=_expectedIcon)'iconKey':_iconKey,
          if(existing!=null&&_iconKey!=_expectedIcon)'expectedIconKey':_expectedIcon,
        });
      final saved = row(reply.data['group']);
      final savedId=itemId(saved);
      if((existing!=null&&savedId!=itemId(existing))||
          (_iconKey!=_expectedIcon&&(!saved.containsKey('iconKey')||saved['iconKey']!=_iconKey))){
        throw const AuthFailure('invalid_response');
      }
      if (mounted) Navigator.pop(context, saved);
    } catch (error) {
      final conflict=error is AuthFailure&&error.status==409&&error.code=='category_icon_changed';
      final uncertain=error is! AuthFailure||(!error.invalidSession&&
        (error.status<400||error.status==408||error.status>=500||error.code=='invalid_response'));
      if(mounted&&widget.group!=null&&(conflict||(_iconKey!=_expectedIcon&&uncertain))){
        // A committed icon write can lose its response. Do not allow the
        // stale preview/baseline to silently omit a later icon removal.
        await _reloadGroup();
        return;
      }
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
      if(_notice!=null)Padding(padding:const EdgeInsets.only(bottom:8),child:Text(_notice!)),
      if(_reloadRequired)TextButton.icon(onPressed:_busy?null:_reloadGroup,
        icon:const Icon(Icons.refresh),label:const Text('Tải lại danh mục')),
      Row(children:[
        CategoryIcon(iconKey:_iconKey,line:_line,size:64),
        const SizedBox(width:12),
        Expanded(child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
          const Text('Icon danh mục'),
          OutlinedButton.icon(onPressed:_busy||_reloadRequired||!widget.imagesEnabled?null:_pickIcon,
            icon:const Icon(Icons.add_photo_alternate_outlined),label:const Text('Chọn icon')),
        ])),
        IconButton(tooltip:'Bỏ icon',onPressed:_busy||_reloadRequired||_iconKey==null?null:()=>setState(()=>_iconKey=null),
          icon:const Icon(Icons.delete_outline)),
      ]),
      const SizedBox(height:8),
      CompactPair(firstFlex:2,secondFlex:1,
        first:TextField(controller:_name,enabled:!_busy,maxLength:120,
          decoration:const InputDecoration(labelText:'Tên danh mục',counterText:'')),
        second:TextField(controller:_sort,enabled:!_busy,keyboardType:TextInputType.number,
          decoration:const InputDecoration(labelText:'Thứ tự'))),
      DropdownButtonFormField<String>(key:ValueKey(_reloadSerial==0?'catalog-group-line':'catalog-group-line-$_reloadSerial'),initialValue:_line,isExpanded:true,
        decoration:const InputDecoration(labelText:'Nhóm lớn'),
        items:const [DropdownMenuItem(value:'NOTEBOOK',child:Text('Tập Vở')),DropdownMenuItem(value:'STATIONERY',child:Text('VPP'))],
        onChanged:_busy?null:(v)=>setState(()=>_line=v)),
      TextField(controller:_code,enabled:!_busy,maxLength:32,decoration:const InputDecoration(labelText:'Mã danh mục')),
      SwitchListTile(title: const Text('Đang kinh doanh'), value: _active,
        onChanged: _busy ? null : (v) => setState(() => _active = v)),
      if (_busy) const LinearProgressIndicator(),
    ]))),
    actions: [TextButton(onPressed: _busy ? null : () => Navigator.pop(context), child: const Text('Hủy')),
      FilledButton(onPressed: _busy||_reloadRequired ? null : _save, child: const Text('Lưu'))],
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
  String get submittedSku=>id==null?sku.text.trim():sku.text;
  Map<String, Object?> data(bool two) {
    final override = price.text.trim().isEmpty ? null : int.tryParse(price.text.trim());
    if ((id==null&&sku.text.trim().isEmpty) || first.text.trim().isEmpty ||
        (two && second.text.trim().isEmpty) ||
        (price.text.trim().isNotEmpty && (override == null || override < 0))) {
      throw const FormatException('variant');
    }
    return {if (id != null) 'id': id, 'sku': submittedSku, 'value1': first.text.trim(),
      'value2': two ? second.text.trim() : '', 'priceOverrideVnd': override, 'active': active,
      'imageKey': imageKey,'galleryKeys':galleryKeys};
  }
}

/// Unsaved pack changes belong to the product editor. A saved SKU keeps
/// its ID, unit and theme; only price, conversion and activation are editable.
class _SalePackDraft {
  _SalePackDraft(this.base,[this.source])
    : sku=TextEditingController(text:asText(source?['sku'])),
      factor=TextEditingController(text:asText(source?['unitsPerCarton'])),
      price=TextEditingController(text:asText(source?['priceVnd']??0)),
      unit=asText(source?['unit']??'Thùng'),active=source?['active']==true;
  final _VariantDraft? base;
  final Map<String,dynamic>? source;
  final TextEditingController sku,factor,price;
  String unit;
  bool active,discard=false;
  bool get saved=>source!=null;
  void dispose(){sku.dispose();factor.dispose();price.dispose();}
  Map<String,Object?>? change(){
    final old=source;
    if(old!=null&&discard){
      return {'kind':'discard','productId':old['productId'],
        'expectedPriceVnd':old['priceVnd']};
    }
    final amount=int.tryParse(price.text.trim()),count=int.tryParse(factor.text.trim());
    if(amount==null||amount<0||amount>1000000000000||count==null||count<1||count>1000000){
      throw const FormatException('pack');
    }
    if(old!=null){
      if(amount==old['priceVnd']&&count==old['unitsPerCarton']&&active==old['active'])return null;
      if(active&&amount==0)throw const FormatException('pack');
      return {'kind':'edit','productId':old['productId'],'priceVnd':amount,
        'expectedPriceVnd':old['priceVnd'],'active':active,'expectedActive':old['active'],
        'unitsPerCarton':count,'expectedUnitsPerCarton':old['unitsPerCarton']};
    }
    final code=sku.text.trim().toUpperCase();
    if(!RegExp(r'^[A-Z0-9][A-Z0-9._-]{0,63}$').hasMatch(code)||active&&amount==0){
      throw const FormatException('pack');
    }
    return {'kind':'create','sku':code,'baseVariantSku':base?.submittedSku,
      'unit':unit,'priceVnd':amount,'unitsPerCarton':count,'active':active};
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
      builder: (_) => _GroupEditor(group: null, call: widget.call, sessionError: widget.sessionError,
        api:widget.api,token:widget.token,imagesEnabled:widget.imagesEnabled));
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
  late String? _expectedPriceRevision=widget.product?['priceRevision'] as String?;
  late bool _expectedShowUnitPrice=widget.product?['showUnitPrice']!=false;
  late bool _showUnitPrice=_expectedShowUnitPrice;
  bool get _notebook=>_groups.any((g)=>itemId(g)==_group&&g['line']=='NOTEBOOK');
  bool _uploading = false;
  String? _saveBlocked;
  bool get _locked => _busy || _uploading;
  late final List<_VariantDraft> _variants = [
    for (final v in rows(widget.product?['variants'] ?? [])) _VariantDraft(v),
  ];
  late final List<_SalePackDraft> _packs=[
    for(final p in rows(widget.product?['adminPacks']??[]))
      _SalePackDraft(_variants.where((v)=>v.id!=null&&v.id==p['baseVariantId']).firstOrNull,p),
  ];
  void _removePack(_SalePackDraft pack){
    setState(()=>_packs.remove(pack));
    WidgetsBinding.instance.addPostFrameCallback((_)=>pack.dispose());
  }
  bool _busy = false;
  bool get _fixedOptions => _variants.any((v) => v.id != null);
  bool get _two => _second.text.trim().isNotEmpty;
  @override
  void dispose() {
    for (final c in [_sku, _name, _unit, _price, _desc, _first, _second]) { c.dispose(); }
    for (final v in _variants) { v.dispose(); }
    for (final p in _packs) { p.dispose(); }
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
  Widget _packFields(_VariantDraft? base)=>Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
    for(final pack in _packs.where((p)=>identical(p.base,base))) Card(
      key:ObjectKey(pack),margin:const EdgeInsets.only(bottom:8),
      child:Padding(padding:const EdgeInsets.all(10),child:Column(
        crossAxisAlignment:CrossAxisAlignment.stretch,children:[
          if(pack.discard)...[
            Text('Bỏ bản nháp ${asText(pack.source?['sku'])} khi lưu'),
            TextButton(onPressed:_locked?null:()=>setState(()=>pack.discard=false),child:const Text('Giữ lại')),
          ]else...[
            Text(pack.saved?'Quy cách đã lưu':'Quy cách mới',style:Theme.of(context).textTheme.titleSmall),
            if(pack.saved)Text('SKU: ${pack.sku.text} · ${pack.unit}')
            else ...[
              _input(pack.sku,'Mã SKU quy cách',64),
              DropdownButtonFormField<String>(key:ObjectKey(pack.sku),initialValue:pack.unit,isExpanded:true,
                decoration:const InputDecoration(labelText:'Đơn vị quy cách'),
                items:[for(final u in const ['Thùng','Cây','Bao'])
                  if(!_notebook||u=='Thùng'||u==pack.unit)DropdownMenuItem(value:u,child:Text(u))],
                onChanged:_locked||_notebook?null:(u){if(u!=null)setState(()=>pack.unit=u);}),
              const SizedBox(height:8),
            ],
            CompactPair(first:_input(pack.factor,'Số lượng / quy cách',7,numeric:true),
              second:_input(pack.price,'Giá quy cách (đ)',13,numeric:true)),
            SwitchListTile(title:const Text('Mở bán quy cách'),value:pack.active,
              subtitle:const Text('Cần giá dương, sản phẩm và chủ đề đang bán.'),
              onChanged:_locked?null:(value)=>setState(()=>pack.active=value)),
            if(pack.saved)Text(pack.source?['available']==true?'Đang bán theo dữ liệu đã lưu':
              pack.source?['active']==true?'Đã bật nhưng chưa khả dụng':'Chưa mở bán'),
            if(!pack.saved)TextButton(onPressed:_locked?null:()=>_removePack(pack),
              child:const Text('Bỏ quy cách mới')),
            if(pack.saved&&pack.source?['active']==false)TextButton(
              onPressed:_locked?null:()=>setState(()=>pack.discard=true),
              child:const Text('Bỏ bản nháp khi lưu')),
          ],
        ]),
      )),
    OutlinedButton.icon(onPressed:_locked||_packs.length>=200?null:()=>setState(()=>_packs.add(_SalePackDraft(base))),
      icon:const Icon(Icons.add),label:const Text('Thêm quy cách')),
  ]);
  // Only changed/removed persisted packs lose their draft edits. New packs
  // and unrelated product text stay in the editor for explicit review.
  void _refreshPackDrafts(List<Map<String,dynamic>> current){
    final previous={for(final p in _packs.where((p)=>p.saved)) p.source!['productId']:p};
    final next=<_SalePackDraft>[];
    for(final p in current){
      final prior=previous[p['productId']];
      final base=_variants.where((v)=>v.id!=null&&v.id==p['baseVariantId']).firstOrNull;
      if(prior!=null&&identical(prior.base,base)&&
          ['sku','unit','baseVariantId','priceVnd','unitsPerCarton','active','available']
            .every((key)=>prior.source![key]==p[key])){
        next.add(prior);
      }else{
        next.add(_SalePackDraft(base,p));
      }
    }
    final removed=_packs.where((p)=>p.saved&&!next.contains(p)).toList();
    final unsaved=_packs.where((p)=>!p.saved).toList();
    _packs..clear()..addAll(next)..addAll(unsaved);
    WidgetsBinding.instance.addPostFrameCallback((_){
      for(final p in removed){p.dispose();}
    });
  }
  Future<void> _save() async {
    if (_locked||_saveBlocked!=null) return;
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
    final packChanges=<Map<String,Object?>>[];
    try{
      for(final p in _packs){
        if(!p.saved&&(_notebook&&p.unit!='Thùng'||p.base==null&&_variants.isNotEmpty)){
          throw const FormatException('pack');
        }
        final change=p.change();
        if(change!=null)packChanges.add(change);
      }
    }catch(_){
      tandoToast(context,'Kiểm tra SKU, đơn vị quy cách, chủ đề, số lượng và giá. Quy cách mở bán cần giá lớn hơn 0.',error:true);
      return;
    }
    setState(() { _busy = true; });
    try {
      final existing = widget.product;
      await widget.call(existing == null ? 'products' : 'products/${itemId(existing)}',
        method: existing == null ? 'POST' : 'PUT', body: {
          'groupId': _group, 'sku': existing == null ? _sku.text.trim() : existing['sku'],
          'name': _name.text.trim(), 'unit': _unit.text.trim(),
          'priceVnd': price, 'description': _desc.text.trim(), 'active': _active, 'imageKey': _imageKey,
          'retailEnabled':!_notebook&&_retailEnabled,'galleryKeys':_gallery,
          if(existing==null||_showUnitPrice!=_expectedShowUnitPrice)'showUnitPrice':_showUnitPrice,
          if(existing!=null&&_showUnitPrice!=_expectedShowUnitPrice)'expectedShowUnitPrice':_expectedShowUnitPrice,
          if(existing!=null&&_expectedPriceRevision!=null)'expectedPriceRevision':_expectedPriceRevision,
          'optionName1': variants.isEmpty ? null : _first.text.trim(),
          'optionName2': variants.isEmpty || !_two ? null : _second.text.trim(),
          'variants': variants,
          if(packChanges.isNotEmpty)'packChanges':packChanges,
        });
      if (mounted) Navigator.pop(context, true);
    } catch (error) {
      final existing=widget.product;
      if(error is AuthFailure&&const {'product_changed','pack_changed'}.contains(error.code)&&
          error.status==409&&existing!=null){
        try{
          refreshReads(widget.api,{ReadDomain.products});
          final reply=await widget.call('products/${itemId(existing)}');
          final latest=reply.data['product'];
          if(latest is! Map||latest['id']!=itemId(existing)||latest['showUnitPrice'] is! bool||
              latest['priceVnd'] is! int||latest['priceRevision'] is! String||
              latest['active'] is! bool||latest['retailEnabled'] is! bool||
              latest['unit'] is! String||!_groups.any((g)=>itemId(g)==latest['groupId'])){
            throw const AuthFailure('invalid_response');
          }
          final currentVariants=rows(latest['variants']??[]);
          final savedVariants={for(final v in currentVariants)itemId(v):v};
          if(_variants.where((v)=>v.id!=null).length!=savedVariants.length||
              _variants.any((v)=>v.id!=null&&!savedVariants.containsKey(v.id))){
            throw const AuthFailure('invalid_response');
          }
          final currentPacks=rows(latest['adminPacks']??[]);
          if(latest['adminPacks']==null&&(_packs.any((p)=>p.saved)||error.code=='pack_changed')){
            throw const AuthFailure('invalid_response');
          }
          if(!mounted)return;
          setState((){
            if(_expectedPriceRevision!=latest['priceRevision']||error.code=='product_changed'){
              _expectedPriceRevision=latest['priceRevision'] as String;
              _expectedShowUnitPrice=latest['showUnitPrice'] as bool;
              _showUnitPrice=_expectedShowUnitPrice;
              _price.text=asText(latest['priceVnd']);
              _active=latest['active'] as bool;
              _retailEnabled=latest['retailEnabled'] as bool;
              _group=latest['groupId'] as String;
              _unit.text=asText(latest['unit']);
              for(final variant in _variants){
                final stored=savedVariants[variant.id];
                if(stored!=null){
                  variant.price.text=asText(stored['priceOverrideVnd']);
                  variant.active=stored['active']==true;
                }
              }
            }
            _refreshPackDrafts(currentPacks);
            _busy=false;
          });
          tandoToast(context,'Giá hoặc trạng thái bán đã thay đổi. Đã tải lại dữ liệu liên quan; kiểm tra trước khi lưu. Nội dung không xung đột vẫn được giữ.',error:true);
          return;
        }catch(refreshError){
          if(mounted){
            setState((){
              _busy=false;
              _saveBlocked='Không thể tải lại dữ liệu mới. Đóng và mở lại sản phẩm trước khi lưu.';
            });
            tandoToast(context,authMessage(refreshError),error:true);
          }
          if(refreshError is AuthFailure&&refreshError.invalidSession)widget.sessionError(refreshError);
          return;
        }
      }
      if (mounted) {
        setState(() {
          _busy=false;
          // A lost response may hide an already committed product/pack
          // change. Never offer another submission of the same draft.
          if(error is! AuthFailure||error.status<400||error.status>=500||
              error.code=='invalid_response'){
            _saveBlocked='Chưa xác nhận được kết quả lưu. Đóng, tải lại danh mục và kiểm tra sản phẩm theo SKU trước khi thử lại.';
          }
        });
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
            child:CategoryLabel(label:asText(g['name']),iconKey:g['iconKey'],line:g['line']))],
          onChanged: _locked ? null : (v) { if (v != null) setState(() => _group = v); }),
        if (_groups.isEmpty) const Text('Chưa có danh mục. Tạo danh mục mới để lưu sản phẩm.'),
        TextButton.icon(onPressed: _locked ? null : _createGroup, icon: const Icon(Icons.create_new_folder_outlined),
          label: const Text('Tạo danh mục mới')),
        const SizedBox(height: 8),
        _input(_sku, internalCatalogSku(widget.product?['sku']) ? 'Mã nhóm nội bộ' : 'Mã sản phẩm',
          64, fixed: widget.product != null),
        _input(_name, 'Tên sản phẩm', 160),
        Card(child:Padding(padding:const EdgeInsets.all(10),child:Column(
          crossAxisAlignment:CrossAxisAlignment.stretch,children:[
          Text('Hình thức bán hàng',style:Theme.of(context).textTheme.titleMedium),
          if(_notebook)const Text('Tập Vở: chỉ đặt theo thùng.')
          else SwitchListTile(title:const Text('Cho phép bán lẻ'),value:_retailEnabled,
            subtitle:const Text('Khách đã duyệt giá có thể đặt theo đơn vị gốc khi có giá hợp lệ.'),
            onChanged:_locked?null:(v)=>setState(()=>_retailEnabled=v)),
          CompactPair(first:_input(_unit,'Đơn vị tính',40),
            second:_input(_price,'Giá mặc định (đ)',13,numeric:true)),
          SwitchListTile(key:const ValueKey('catalog-show-unit-price'),
            title:const Text('Hiển thị giá đơn vị tham khảo'),value:_showUnitPrice,
            subtitle:const Text('Không mở bán lẻ. Giá đặt lẻ hợp lệ luôn hiển thị cho khách đã duyệt giá. Giá 0 là chưa có giá.'),
            onChanged:_locked?null:(v)=>setState(()=>_showUnitPrice=v)),
          SwitchListTile(title:const Text('Đang kinh doanh'),value:_active,
            onChanged:_locked?null:(v)=>setState(()=>_active=v)),
          if(_variants.isEmpty||_packs.any((p)=>p.base==null))...[
            const Divider(),
            const Text('Quy cách bán · Giá độc lập, không tự tính từ giá đơn vị.'),
            _packFields(null),
          ]else const Text('Thiết lập quy cách riêng trong từng chủ đề bên dưới.'),
        ]))),
        _input(_desc, 'Mô tả', 1000),
        _photo(_imageKey, (key) => _imageKey = key, () => _imageKey = null),
        _galleryEditor(_gallery),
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
            const Divider(),
            const Text('Quy cách của chủ đề này'),
            _packFields(v),
            if (v.id == null) TextButton(onPressed: _locked ? null : () {
              final removed=_packs.where((p)=>identical(p.base,v)).toList();
              setState((){_variants.remove(v);_packs.removeWhere(removed.contains);});
              // Controllers are disposed after the removed field leaves the tree.
              WidgetsBinding.instance.addPostFrameCallback((_){
                v.dispose();for(final p in removed){p.dispose();}
              });
            }, child: const Text('Bỏ phân loại mới')),
          ]),
        )),
        TextButton.icon(onPressed: _locked || _variants.length >= 40 || _packs.any((p)=>p.base==null) ? null : () =>
          setState(() => _variants.add(_VariantDraft())), icon: const Icon(Icons.add),
          label: const Text('Thêm phân loại')),
          if (_locked) const LinearProgressIndicator(),
      ],
    ))),
    actions: [
      if(_saveBlocked!=null)Text(_saveBlocked!),
      TextButton(onPressed: _locked ? null : (){
        if(_saveBlocked!=null){refreshReads(widget.api,{ReadDomain.products});}
        Navigator.pop(context);
      }, child: Text(_saveBlocked==null?'Hủy':'Đóng để kiểm tra')),
      FilledButton(onPressed: _locked||_saveBlocked!=null ? null : _save, child: const Text('Lưu sản phẩm'))],
  ));
}

/// The same detail surface is used by catalog, quick order and home CTA.
Future<void> showProductSheet(BuildContext context, {
  required Map<String,dynamic> product,
  required ValueChanged<AuthFailure> sessionError,
  Future<void> Function(List<Map<String,Object?>>)? onAdd,
  Future<void> Function(List<Map<String,Object?>>)? onDraft,
  bool draftOnly=false,
  bool customerLayout=true,
}) => showModalBottomSheet<void>(
  context:context,isScrollControlled:true,useSafeArea:true,
  isDismissible:false,enableDrag:false,
  constraints:const BoxConstraints(maxWidth:640),
  builder:(_)=>DraggableScrollableSheet(
    expand:false,initialChildSize:.85,minChildSize:.55,maxChildSize:.97,
    shouldCloseOnMinExtent:false,
    builder:(_,controller)=>ProductCartDialog(product:product,onAdd:onAdd,
      onDraft:onDraft,draftOnly:draftOnly,sessionError:sessionError,
      customerLayout:customerLayout,scrollController:controller),
  ),
);

/// Select only images belonging to the chosen theme. A missing image must
/// not silently show a different theme's cover.
List<String> productGallery(Map<String,dynamic> source) {
  final gallery=source['galleryKeys'];
  return <String>{
    if(CatalogImages.valid(source['imageKey'])) source['imageKey'] as String,
    if(gallery is List)
      for(final key in gallery) if(CatalogImages.valid(key)) key as String,
  }.toList(growable:false);
}

/// The keyed gallery owns its page position. Changing the theme replaces it
/// instead of briefly reusing an old cover or restoring the old page index.
class _CustomerCoverGallery extends StatefulWidget {
  const _CustomerCoverGallery({super.key,required this.images,required this.portrait});
  final List<String> images;
  final bool portrait;
  @override
  State<_CustomerCoverGallery> createState()=>_CustomerCoverGalleryState();
}
class _CustomerCoverGalleryState extends State<_CustomerCoverGallery>{
  final _pages=PageController(keepPage:false);
  int _index=0;
  @override
  void dispose(){_pages.dispose();super.dispose();}
  Future<void> _zoom(String image) async {
    await showDialog<void>(context:context,useSafeArea:true,builder:(ctx)=>Dialog.fullscreen(
      child:Scaffold(appBar:AppBar(leading:const CloseButton(),title:const Text('Ảnh sản phẩm')),
        body:LayoutBuilder(builder:(ctx,constraints)=>InteractiveViewer(
          minScale:1,maxScale:4,
          child:SizedBox(width:constraints.maxWidth,height:constraints.maxHeight,
            child:CatalogImage(imageKey:image,size:constraints.maxWidth)),
        ))),
    ));
  }
  @override
  Widget build(BuildContext context)=>Column(mainAxisSize:MainAxisSize.min,children:[
    AspectRatio(aspectRatio:widget.portrait?3/4:1,child:LayoutBuilder(builder:(ctx,constraints)=>
      ClipRRect(borderRadius:BorderRadius.circular(12),child:ColoredBox(
        color:Theme.of(context).colorScheme.surfaceContainerLow,
        child:PageView.builder(controller:_pages,onPageChanged:(i)=>setState(()=>_index=i),
          itemCount:widget.images.isEmpty?1:widget.images.length,itemBuilder:(_,i){
            final key=widget.images.isEmpty?null:widget.images[i];
            final image=CatalogImage(key:ValueKey('theme-preview-$i'),imageKey:key,size:constraints.maxWidth);
            if(key==null||!CatalogImages.canDisplayAt(context,key))return image;
            return Semantics(button:true,label:'Xem ảnh sản phẩm toàn màn hình',
              child:GestureDetector(onTap:()=>_zoom(key),child:image));
          }),
      )),
    )),
    if(widget.images.length>1)Padding(padding:const EdgeInsets.only(top:4),child:Text(
      '${_index+1} / ${widget.images.length} · Vuốt ngang',textAlign:TextAlign.center,
      style:Theme.of(context).textTheme.bodySmall)),
  ]);
}

class ProductCartDialog extends StatefulWidget {
  const ProductCartDialog({super.key, required this.product, this.onAdd, required this.sessionError,
    this.onDraft,this.draftOnly=false,this.scrollController,this.customerLayout=true});
  final Map<String,dynamic> product;
  final Future<void> Function(List<Map<String,Object?>>)? onAdd;
  final Future<void> Function(List<Map<String,Object?>>)? onDraft;
  final bool draftOnly,customerLayout;
  final ValueChanged<AuthFailure> sessionError;
  final ScrollController? scrollController;
  @override
  State<ProductCartDialog> createState() => _ProductCartDialogState();
}
class _ProductCartDialogState extends State<ProductCartDialog> {
  final Map<(String,String?),int> quantities = {};
  String? selectedTheme;
  bool busy = false;
  bool get variants => widget.product['hasVariants'] == true;
  bool get canOrder => widget.onAdd!=null && !widget.draftOnly && widget.product['sellableAvailable']!=false && widget.product['minPriceVnd'] is int;
  bool get canDraft => widget.onDraft!=null && (canOrder || widget.draftOnly);
  bool get hasQuantity => quantities.values.any((q)=>q>0);
  void change((String,String?) id, int delta) {
    setState(() {
      final next = (quantities[id] ?? 0) + delta;
      if (next >= 0 && next <= 999) quantities[id] = next;
    });
  }
  Future<void> add({bool draft=false}) async {
    if (busy || !hasQuantity || (draft ? !canDraft : !canOrder)) return;
    setState(() => busy = true);
    try {
      await (draft?widget.onDraft!:widget.onAdd!)([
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
  String themeName(Map<String,dynamic> v)=>[v['value1'],v['value2']]
    .map(asText).where((s)=>s.isNotEmpty).join(' · ');
  String packNote(Map<String,dynamic> pack)=>
    '1 ${pack['unit']} = ${pack['unitsPerCarton']} ${widget.product['unit']}';
  Widget quantity((String,String?) id, String label, Object? price, {String packNote = '',String? unit}) => Column(
    crossAxisAlignment: CrossAxisAlignment.start, children: [
      Text(label, style: Theme.of(context).textTheme.titleSmall),
      if (packNote.isNotEmpty) catalogPackHint(context, packNote),
      Row(children: [
        Expanded(child: Text(price==null?(widget.draftOnly?'Giá khi kết nối':'Chờ duyệt xem giá'):unit==null?money(price):'${money(price)} / $unit', style: catalogPriceStyle(context))),
        if((canOrder&&price is int)||canDraft)...[
          IconButton(tooltip: 'Giảm số lượng', onPressed: busy || (quantities[id] ?? 0) == 0 ? null : () => change(id,-1),
            icon: const Icon(Icons.remove_circle_outline)),
          Text('${quantities[id] ?? 0}'),
          IconButton(tooltip: 'Tăng số lượng', onPressed: busy || (quantities[id] ?? 0) >= 999 ? null : () => change(id,1),
            icon: const Icon(Icons.add_circle_outline)),
        ],
      ]),
    ]);
  Widget packQuantity(Map<String,dynamic> pack)=>quantity(
    (itemId({'id':pack['productId']}),null),
    '${pack['unit']} · ${pack['sku']}',pack['priceVnd'],unit:asText(pack['unit']),
    packNote:packNote(pack));
  Future<void> _pickTheme(List<Map<String,dynamic>> options,String? current)async{
    final picked=await showModalBottomSheet<String>(context:context,isScrollControlled:true,useSafeArea:true,
      constraints:const BoxConstraints(maxWidth:640),builder:(ctx)=>FractionallySizedBox(heightFactor:.65,
        child:SafeArea(top:false,child:Column(children:[
          Padding(padding:const EdgeInsets.fromLTRB(16,8,8,4),child:Row(children:[
            Expanded(child:Text('Chọn chủ đề',style:Theme.of(ctx).textTheme.titleLarge)),
            IconButton(tooltip:'Đóng chủ đề',onPressed:()=>Navigator.pop(ctx),icon:const Icon(Icons.close)),
          ])),
          Expanded(child:ListView.builder(itemCount:options.length,itemBuilder:(ctx,i){
            final option=options[i],id=itemId(option),images=productGallery(option);
            return ListTile(key:ValueKey('theme-$id'),selected:id==current,
              leading:SizedBox(width:36,height:48,child:CatalogImage(
                imageKey:images.firstOrNull,size:36)),
              title:Text(themeName(option)),
              subtitle:images.isEmpty?null:Text('${images.length} ảnh'),
              trailing:id==current?const Icon(Icons.check_circle_outline):null,
              onTap:()=>Navigator.pop(ctx,id));
          })),
        ]))));
    if(mounted&&!busy&&picked!=null)setState(()=>selectedTheme=picked);
  }

  Widget _customerPreview(Map<String,dynamic> p,List<Map<String,dynamic>> options,
      Map<String,dynamic>? selected,List<String> keys,List<Map<String,dynamic>> selectedPacks){
    final theme=Theme.of(context),source=variants?(selected??<String,dynamic>{}):p;
    final unit=asText(p['unit']),sku=asText(source['sku']),code=asText(p['groupCode']);
    final retail=catalogRetailOrderable(p,selected);
    final price=retail?source['priceVnd']:source['unitPriceVnd'];
    final hasPrice=price is int||selectedPacks.any((pack)=>pack['priceVnd'] is int);
    final gallery=_CustomerCoverGallery(key:ValueKey('gallery-${selected?['id']??'base'}'),
      images:keys,portrait:p['productLine']!='STATIONERY');
    Widget priceLine(String label,Object? value,{bool primary=false})=>Padding(
      padding:const EdgeInsets.only(top:8),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
        Text(label,style:theme.textTheme.bodySmall),
        Text(money(value),style:primary?catalogPriceStyle(context,base:theme.textTheme.titleMedium):
          theme.textTheme.titleSmall?.copyWith(fontWeight:FontWeight.w600)),
      ]));
    final info=Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
      if(code.isNotEmpty)Text(code,style:theme.textTheme.labelMedium),
      Text(asText(p['name']),key:const ValueKey('product-preview-name'),style:theme.textTheme.titleMedium?.copyWith(fontWeight:FontWeight.w700)),
      if(sku.isNotEmpty&&!internalCatalogSku(sku))Text('Mã: $sku',style:theme.textTheme.bodySmall),
      if(selected!=null)...[
        const SizedBox(height:8),
        Text('Chủ đề',style:theme.textTheme.labelMedium),
        OutlinedButton(key:const ValueKey('theme-selector'),onPressed:busy?null:()=>_pickTheme(options,itemId(selected)),
          style:OutlinedButton.styleFrom(padding:const EdgeInsets.symmetric(horizontal:8,vertical:6),
            minimumSize:const Size(0,48),shape:RoundedRectangleBorder(borderRadius:BorderRadius.circular(10))),
          child:Row(children:[
            Expanded(child:Text(themeName(selected),maxLines:2,overflow:TextOverflow.ellipsis)),
            const Icon(Icons.expand_more,size:18),
          ])),
      ],
      if(price is int)priceLine(retail?'Giá / $unit':'Giá tham khảo / $unit',price,primary:retail),
      for(final pack in selectedPacks)...[
        if(pack['priceVnd'] is int)priceLine('Giá ${asText(pack['unit']).toLowerCase()}',pack['priceVnd'],primary:true),
        catalogPackHint(context,packNote(pack)),
      ],
      if(!hasPrice)Padding(padding:const EdgeInsets.only(top:8),child:Text(
        widget.draftOnly?'Giá khi kết nối':'Chờ duyệt xem giá',style:theme.textTheme.bodySmall)),
      if(p['productLine']=='NOTEBOOK')Padding(padding:const EdgeInsets.only(top:6),
        child:Text('Chỉ đặt theo thùng',style:theme.textTheme.labelMedium)),
      if(selectedPacks.isEmpty&&catalogPackNote(p,selected?['sku']).isNotEmpty)
        catalogPackHint(context,catalogPackNote(p,selected?['sku'])),
      if(widget.draftOnly)const Text('Mất kết nối · Giá khi kết nối lại.'),
    ]);
    return LayoutBuilder(builder:(ctx,constraints){
      final scale=MediaQuery.textScalerOf(ctx).scale(14)/14;
      if(constraints.maxWidth<280||scale>1.5){
        return Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
          Center(child:SizedBox(width:constraints.maxWidth.clamp(0.0,300.0).toDouble(),child:gallery)),
          const SizedBox(height:12),info,
        ]);
      }
      final coverFlex=constraints.maxWidth<310?60:57;
      return Row(crossAxisAlignment:CrossAxisAlignment.start,children:[
        Expanded(flex:coverFlex,child:gallery),const SizedBox(width:12),Expanded(flex:100-coverFlex,child:info),
      ]);
    });
  }

  @override
  Widget build(BuildContext context) {
    final p = widget.product;
    final options = variants ? rows(p['variants']).where((v)=>v['active']!=false).toList() : <Map<String,dynamic>>[];
    final packs=catalogPackRows(p);
    final selected=options.where((v)=>v['id']==selectedTheme).firstOrNull ??
      options.firstOrNull;
    final source=variants?(selected??<String,dynamic>{}):p;
    final keys=productGallery(source);
    final selectedPacks=packs.where((pack)=>pack['baseVariantId']==selected?['id']).toList();
    return PopScope(canPop: !busy, child: SafeArea(top:false,child: Column(
      children:[
        Expanded(child:SingleChildScrollView(controller:widget.scrollController,
          padding:EdgeInsets.fromLTRB(widget.customerLayout?12:16,8,widget.customerLayout?12:16,16),child:Column(
          crossAxisAlignment:CrossAxisAlignment.start,children:[
            Center(child:Container(width:36,height:4,margin:const EdgeInsets.only(bottom:12),
              decoration:BoxDecoration(color:Theme.of(context).colorScheme.outlineVariant,
                borderRadius:BorderRadius.circular(2)))),
            if(widget.customerLayout)...[
              _customerPreview(p,options,selected,keys,selectedPacks),
              if(catalogDescription(p).isNotEmpty)ExpansionTile(
                tilePadding:EdgeInsets.zero,childrenPadding:const EdgeInsets.only(bottom:8),
                title:const Text('Thông tin sản phẩm'),
                expandedCrossAxisAlignment:CrossAxisAlignment.start,
                children:[Align(alignment:Alignment.centerLeft,child:Text(catalogDescription(p)))],
              ),
              const Divider(),
              Text(canOrder||canDraft?'Chọn số lượng đặt hàng':'Quy cách sản phẩm',style:Theme.of(context).textTheme.titleMedium),
              const SizedBox(height:8),
            ]else...[
            Text(asText(p['name']),style:Theme.of(context).textTheme.titleLarge),
            const SizedBox(height:8),
            Center(child:SizedBox(width:168,child:AspectRatio(aspectRatio:3/4,
              child:PageView.builder(key:ValueKey('gallery-${selected?['id']??'base'}'),
                itemCount:keys.isEmpty?1:keys.length,itemBuilder:(_,i)=>CatalogImage(
                  key:ValueKey('theme-preview-$i'),imageKey:keys.isEmpty?null:keys[i],size:168))))),
            if(keys.length>1)Center(child:Text('${keys.length} ảnh · Vuốt ngang để xem')),
            if(options.isNotEmpty)...[
              const SizedBox(height:8),
              Text('Chủ đề',style:Theme.of(context).textTheme.titleSmall),
              Wrap(spacing:8,runSpacing:4,children:[
                for(final v in options)ChoiceChip(key:ValueKey('theme-${itemId(v)}'),
                  label:Text(themeName(v)),selected:v['id']==selected?['id'],
                  onSelected:busy?null:(_)=>setState(()=>selectedTheme=itemId(v))),
              ]),
            ],
            if(p['productLine']=='NOTEBOOK')const Text('Chỉ đặt theo thùng'),
            if(widget.draftOnly)const Text('Mất kết nối · Giá khi kết nối lại.'),
            if(selectedPacks.isNotEmpty)
              for(final pack in selectedPacks)catalogPackHint(context,packNote(pack))
            else if(catalogPackNote(p,selected?['sku']).isNotEmpty)
              catalogPackHint(context,catalogPackNote(p,selected?['sku'])),
            if(catalogDescription(p).isNotEmpty)Text(catalogDescription(p)),
            const Divider(),
            ],
            if(variants)...[
              for(final v in options)...[
                Text('Chủ đề: ${themeName(v)}',style:Theme.of(context).textTheme.titleMedium),
                if(!catalogRetailOrderable(p,v)&&v['unitPriceVnd'] is int)
                  Text('${money(v['unitPriceVnd'])} / ${asText(p['unit'])}',style:catalogPriceStyle(context)),
                if(catalogRetailOrderable(p,v))quantity((itemId(p),itemId(v)),asText(v['sku']),
                  v['priceVnd'],unit:asText(p['unit']),
                  packNote:packs.any((pack)=>pack['baseVariantId']==v['id'])?'':catalogPackNote(p,v['sku'])),
                for(final pack in packs.where((x)=>x['baseVariantId']==v['id']))
                  packQuantity(pack),
                const Divider(),
              ],
            ]else...[
              if(!catalogRetailOrderable(p)&&p['unitPriceVnd'] is int)
                Text('${money(p['unitPriceVnd'])} / ${asText(p['unit'])}',style:catalogPriceStyle(context)),
              if(catalogRetailOrderable(p))quantity((itemId(p),null),'Mã sản phẩm: ${asText(p['sku'])}',
                p['priceVnd'],unit:asText(p['unit'])),
              for(final pack in packs)packQuantity(pack),
            ],
          ],
        ))),
        if(busy)const LinearProgressIndicator(),
        const Divider(height:1),
        Padding(padding:const EdgeInsets.all(12),child:OverflowBar(
          alignment:MainAxisAlignment.end,spacing:8,overflowSpacing:4,children:[
            TextButton(onPressed:busy?null:()=>Navigator.pop(context),child:const Text('Đóng')),
            if(canDraft)OutlinedButton(onPressed:busy||!hasQuantity?null:()=>add(draft:true),
              child:const Text('Lưu nháp')),
            if(canOrder)FilledButton(onPressed:busy||!hasQuantity?null:()=>add(),
              child:const Text('Thêm vào giỏ')),
          ],
        )),
      ],
    )));
  }
}
