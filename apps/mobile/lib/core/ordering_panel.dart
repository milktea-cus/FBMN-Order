import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'catalog_panel.dart';
import 'ui_feedback.dart';
import 'retained_tabs.dart';
import 'order_share.dart';
import 'offline_draft_panel.dart';
import 'order_presentation.dart' show lineConversion;

String orderTime(Object? value) {
  final time = DateTime.tryParse(asText(value));
  if (time == null) return asText(value);
  final v = time.toUtc().add(const Duration(hours: 7));
  String two(int n) => n.toString().padLeft(2, '0');
  return '${two(v.day)}/${two(v.month)}/${v.year} ${two(v.hour)}:${two(v.minute)}';
}

String orderStatus(Object? value) => switch (value) {
  'NEW' => 'Chờ xác nhận',
  'CONFIRMED' => 'Đã xác nhận',
  'DELIVERING' => 'Đang giao',
  'COMPLETED' => 'Hoàn thành',
  'CANCELLED' => 'Đã hủy',
  _ => asText(value),
};

/// Keep the real code intact: older UUID-based codes are ellipsized only in
/// lists, never rewritten in storage, export or detail.
class OrderCodeLabel extends StatelessWidget {
  const OrderCodeLabel(this.code, {super.key});
  final Object? code;
  @override
  Widget build(BuildContext context) {
    final value = asText(code);
    return Tooltip(message: value, child: Text(value, maxLines: 1, overflow: TextOverflow.ellipsis));
  }
}

(Color, Color) orderStatusPalette(Object? status) => switch (status) {
  'NEW' => (const Color(0xFFFEF3C7), const Color(0xFF854D0E)),
  'CONFIRMED' => (const Color(0xFFDBEAFE), const Color(0xFF1D4ED8)),
  'DELIVERING' => (const Color(0xFFEDE9FE), const Color(0xFF6D28D9)),
  'COMPLETED' => (const Color(0xFFDCFCE7), const Color(0xFF166534)),
  'CANCELLED' => (const Color(0xFFFEE2E2), const Color(0xFFB91C1C)),
  _ => (const Color(0xFFF1F5F9), const Color(0xFF475569)),
};

class OrderStatusBadge extends StatelessWidget {
  const OrderStatusBadge(this.status, {super.key});
  final Object? status;
  @override
  Widget build(BuildContext context) {
    final (background, foreground) = orderStatusPalette(status);
    return DecoratedBox(
      decoration: BoxDecoration(color: background, borderRadius: BorderRadius.circular(6)),
      child: Padding(padding: const EdgeInsets.symmetric(horizontal: 8, vertical: 4),
        child: Text(orderStatus(status), style: Theme.of(context).textTheme.labelMedium?.copyWith(
          color: foreground, fontWeight: FontWeight.w700))),
    );
  }
}

Map<String,Object?> cartRef(Map<String,dynamic> line) => {
  'productId': line['productId'], 'variantId': line['variantId'], 'quantity': line['quantity'],
};

class OrderingClient {
  const OrderingClient(this.api,this.token);
  final AuthApi api;
  final String token;
  Future<AuthReply> call(String path, {String method = 'GET', Map<String,Object?>? body}) =>
    api.call('/api/v1/me/$path', method: method, body: body, token: token);
  Future<Map<String,dynamic>> readCart() async => row((await call('cart')).data['cart']);
  Future<Map<String,dynamic>> replace(Map<String,dynamic> cart, List<Map<String,Object?>> items) async =>
    row((await call('cart',method:'PUT',body:{'version':cart['version'],'items':items})).data['cart']);
  Future<void> add(List<Map<String,Object?>> items) async {
    final cart = await readCart();
    final refs = rows(cart['lines']).map(cartRef).toList();
    for (final item in items) {
      final i = refs.indexWhere((r) => r['productId'] == item['productId'] && r['variantId'] == item['variantId']);
      if (i < 0) { refs.add(Map.of(item)); }
      else {
        final quantity = (refs[i]['quantity'] as int) + (item['quantity'] as int);
        if (quantity > 999) throw const AuthFailure('cart_limit');
        refs[i]['quantity'] = quantity;
      }
    }
    await replace(cart,refs);
  }
}

class CartPanel extends StatefulWidget {
  const CartPanel({super.key,required this.client,required this.sessionError,
    required this.openAccount,required this.openOrders});
  final OrderingClient client;
  final ValueChanged<AuthFailure> sessionError;
  final VoidCallback openAccount,openOrders;
  @override
  State<CartPanel> createState() => _CartPanelState();
}
class _CartPanelState extends State<CartPanel> with RetainedReads<CartPanel> {
  @override
  AuthApi get retainedApi => widget.client.api;
  @override
  Set<ReadDomain> get retainedDomains => {ReadDomain.cart, ReadDomain.profile};
  @override
  Duration get retainedTtl => const Duration(seconds: 30);
  @override
  bool get retainedBusy => locked;
  @override
  Future<void> reloadRetained() => load();

  Map<String,dynamic>? cart;
  List<Map<String,dynamic>> addresses = [];
  Map<String,dynamic>? invoice;
  String? addressId,error;
  String? quoteNotice;
  bool wantsInvoice = false,busy = false;
  final notes = TextEditingController();
  late final CheckoutAttempt _checkout = _manager?.checkoutAttempt ?? CheckoutAttempt();
  Map<String,Object?>? get pending => _checkout.pending;
  @override
  void initState() {
    super.initState();
    _checkout.addListener(_checkoutChanged);
    load();
  }
  void _checkoutChanged() {
    if (!mounted) return;
    setState(() {});
    // An older cart widget may have submitted the request before a permission
    // remount. Once it settles, the new cart can reconcile from the server.
    if (!busy && !_checkout.sending && pending == null && cart == null) load();
  }
  @override
  void dispose() {
    _checkout.removeListener(_checkoutChanged);
    if (_manager == null) {
      _checkout.close();
      _checkout.dispose();
    }
    notes.dispose();
    super.dispose();
  }
  void fail(Object e, {bool operation = false}) {
    if (!mounted) return;
    if(e is AuthFailure&&e.code=='price_approval_required'){
      setState((){cart=null;error=authMessage(e);});
    }
    if (operation) {
      tandoToast(context, authMessage(e), error: true);
    } else {
      setState(() => error = authMessage(e));
    }
    if (e is AuthFailure && e.invalidSession) widget.sessionError(e);
  }
  Future<void> refresh() async {
    refreshReads(retainedApi,retainedDomains);
    await load();
  }
  Future<void> load() async {
    if (busy || pending != null) return;
    retainedReadStarted();
    setState(() {busy = true;error = null;});
    try {
      final c = await widget.client.readCart();
      final a = rows((await widget.client.call('addresses')).data['addresses']);
      final raw = (await widget.client.call('invoice')).data['invoice'];
      final bill = raw == null ? null : row(raw);
      for (final entry in a) { itemId(entry); }
      retainedReadCheck();
      if (!mounted) return;
      setState(() {
        if(_changedQuote(cart,c))quoteNotice='Giá hoặc quy cách đã đổi. Kiểm tra giỏ trước khi xác nhận lại.';
        cart = c; addresses = a; invoice = bill;
        retainedReadSucceeded();
        if (!a.any((x) => itemId(x) == addressId)) {
          final defaults = a.where((x) => x['isDefault'] == true);
          addressId = defaults.isNotEmpty ? itemId(defaults.first) : a.isEmpty ? null : itemId(a.first);
        }
      });
    } catch (e) { fail(e); }
    finally { if (mounted) {setState(() => busy = false);retainedFinished();} }
  }
  SessionManager? get _manager => widget.client.api is SessionManager ? widget.client.api as SessionManager : null;
  Future<void> openDraft() async {
    final manager=_manager;
    if(manager==null||manager.offline==null||manager.canViewPrice==false||pending!=null)return;
    final client=widget.client, sessionError=widget.sessionError;
    await Navigator.of(context).push<void>(MaterialPageRoute(builder:(_)=>OfflineDraftPanel(
      manager:manager,token:client.token,sessionError:sessionError,readOnlineCart:()async{
        // Force an online read; never trust a cached cart revision or price.
        refreshReads(client.api,{ReadDomain.cart});
        return client.readCart();
      },apply:(current,items)async{
        final reply=await manager.transferDraftCart(client.token,
          {'version':current['version'],'items':items});
        row(reply.data['cart']);
      })));
    if(mounted)await refresh();
  }
  bool _changedQuote(Map<String,dynamic>? before,Map<String,dynamic> after){
    if(before==null)return false;
    final old=rows(before['lines']);
    return rows(after['lines']).any((line)=>old.any((previous)=>
      previous['productId']==line['productId']&&previous['variantId']==line['variantId']&&
      const ['unitPriceVnd','unit','unitsPerCarton','sku','available'].any((k)=>previous[k]!=line[k])));
  }
  List<Map<String,dynamic>> get lines => cart == null ? [] : rows(cart!['lines']);
  bool get locked => busy || pending != null;
  Future<void> edit({int? index,int? quantity}) async {
    if (locked || cart == null) return;
    final refs = lines.map(cartRef).toList();
    if (index != null) {
      if (quantity == null || quantity == 0) { refs.removeAt(index); }
      else { refs[index]['quantity'] = quantity; }
    }
    setState(() {busy = true;error = null;});
    try {
      final updated = await widget.client.replace(cart!,refs);
      if (mounted) {
        setState(() {
          if(_changedQuote(cart,updated))quoteNotice='Giá hoặc quy cách đã đổi. Kiểm tra giỏ trước khi xác nhận lại.';
          cart = updated;
        });
        tandoToast(context,'Đã cập nhật giỏ hàng.');
      }
    } catch (e) { fail(e, operation: true); }
    finally { if (mounted) {setState(() => busy = false);retainedFinished();} }
  }
  Future<void> changeQuantity(int index) async {
    if (locked || cart == null || index >= lines.length) return;
    final line = lines[index];
    if (line['available'] != true) return;
    final version = cart!['version'];
    final initial = line['quantity'] as int;
    final quantity = await showDialog<int>(context: context,
      builder: (_) => _CartQuantityDialog(initial: initial));
    if (!mounted || quantity == null || quantity == initial) return;
    // The retained cart may refresh while the dialog is open. Never apply an
    // edited number to a different line or a newer cart snapshot.
    final current = lines;
    if (locked || cart?['version'] != version || index >= current.length ||
        current[index]['productId'] != line['productId'] ||
        current[index]['variantId'] != line['variantId'] ||
        current[index]['quantity'] != initial || current[index]['available'] != true) {
      tandoToast(context, 'Giỏ hàng đã thay đổi. Vui lòng nhập lại số lượng.', error: true);
      return;
    }
    await edit(index: index, quantity: quantity);
  }

  Future<void> submit() async {
    if (busy || _checkout.sending) return;
    final Map<String,Object?> payload;
    final exact = pending;
    if (exact != null) {
      payload = exact;
    } else {
      if (cart == null || lines.isEmpty || addressId == null || lines.any((l) => l['available'] != true)) return;
      payload = {'version':cart!['version'],'addressId':addressId,'invoice':wantsInvoice,'notes':notes.text.trim()};
    }
    setState(() {busy = true;error = null;});
    try {
      final order = await _checkout.submit(payload,(exact)async =>
        row((await widget.client.call('cart/checkout',method:'POST',body:exact)).data['order']));
      if (!mounted) return;
      notes.clear();
      setState(() {cart=null; wantsInvoice=false; addressId=null;quoteNotice=null;});
      tandoToast(context, 'Đã gửi đơn ${asText(order['code'])}.');
      widget.openOrders();
    } catch (e) {
      if (!mounted) return;
      // Never retry a rejected quote automatically. The new quote must
      // be displayed and separately submitted by the customer.
      if(e is AuthFailure&&e.status>=400&&e.status<500&&
        const {'order_price_changed','product_unavailable','cart_changed'}.contains(e.code)){
        setState(()=>quoteNotice='Giá, quy cách hoặc giỏ đã thay đổi. Kiểm tra dữ liệu mới và xác nhận lại.');
        try{
          refreshReads(retainedApi,{ReadDomain.cart});
          final current=await widget.client.readCart();
          final refreshed=e.code=='cart_changed'?current:
            await widget.client.replace(current,rows(current['lines']).map(cartRef).toList());
          if(mounted)setState(()=>cart=refreshed);
        }catch(refreshError){
          if(mounted)setState(()=>cart=null);
          fail(refreshError,operation:true);
        }
      }
      fail(e, operation: true);
    } finally { if (mounted) {setState(() => busy = false);retainedFinished();} }
  }
  @override
  Widget build(BuildContext context) {
    final items = lines;
    final ready = !locked && cart != null && items.isNotEmpty && addressId != null &&
      items.every((l) => l['available'] == true) &&
      (!wantsInvoice || (asText(invoice?['legalName']).isNotEmpty && asText(invoice?['billingAddress']).isNotEmpty));
    return ListView(padding: const EdgeInsets.all(16),children: [
      if (busy) const LinearProgressIndicator(),
      if (error != null) Text(error!,style: TextStyle(color: Theme.of(context).colorScheme.error)),
      if(quoteNotice!=null)Card(child:Padding(padding:const EdgeInsets.all(12),
        child:Text(quoteNotice!,key:const ValueKey('cart-quote-notice')))),
      if (pending != null) ...[
        Text(_checkout.sending?'Đang xác nhận đơn hàng.':
          'Chưa xác nhận được kết quả. Hãy gửi lại đúng yêu cầu này để tránh trùng đơn.'),
        FilledButton(onPressed: busy || _checkout.sending ? null : submit,child: const Text('Thử lại gửi đơn')),
      ],
      if (_manager?.offline!=null && _manager?.canViewPrice!=false && pending==null) OutlinedButton.icon(onPressed:openDraft,
        icon:const Icon(Icons.edit_note),label:const Text('Giỏ nháp offline')),
      if (pending == null) TextButton.icon(onPressed: busy ? null : refresh,
        icon: const Icon(Icons.refresh),label: const Text('Tải lại giỏ')),
      if (cart != null && items.isEmpty) const Text('Giỏ hàng đang trống. Hãy chọn sản phẩm.'),
      for (var i = 0; i < items.length; i++) ...[
        Card(child: Padding(padding: const EdgeInsets.all(12), child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,children: [
            Text(asText(items[i]['name']),style: Theme.of(context).textTheme.titleMedium),
            if (asText(items[i]['variantName']).isNotEmpty) Text(asText(items[i]['variantName'])),
            Text('${asText(items[i]['sku'])} · ${asText(items[i]['unit'])}'),
            if(lineConversion(items[i]).isNotEmpty)Text(lineConversion(items[i])),
            if (items[i]['available'] != true) const Text('Ngừng bán — hãy xóa sản phẩm.')
            else Text('${money(items[i]['unitPriceVnd'])} × ${items[i]['quantity']} = ${money((items[i]['unitPriceVnd'] as int) * (items[i]['quantity'] as int))}'),
            Row(children: [
              IconButton(tooltip:'Giảm số lượng',onPressed: locked || (items[i]['quantity'] as int) <= 1 ? null :
                () => edit(index:i,quantity:(items[i]['quantity'] as int)-1),icon: const Icon(Icons.remove_circle_outline)),
              Tooltip(message: 'Nhập số lượng', child: OutlinedButton(
                style: OutlinedButton.styleFrom(minimumSize: const Size(64, 44),
                  padding: const EdgeInsets.symmetric(horizontal: 8)),
                onPressed: locked || items[i]['available'] != true ? null : () => changeQuantity(i),
                child: Text('${items[i]['quantity']}'))),
              IconButton(tooltip:'Tăng số lượng',onPressed: locked || items[i]['available'] != true || (items[i]['quantity'] as int) >= 999 ? null :
                () => edit(index:i,quantity:(items[i]['quantity'] as int)+1),icon: const Icon(Icons.add_circle_outline)),
              const Spacer(),
              IconButton(tooltip:'Xóa khỏi giỏ',onPressed: locked ? null : () => edit(index:i),icon: const Icon(Icons.delete_outline)),
            ]),
          ],
        ))),
      ],
      if (items.isNotEmpty) ...[
        OutlinedButton.icon(onPressed: locked ? null : () => edit(),icon: const Icon(Icons.refresh),
          label: const Text('Cập nhật giá và quy cách')),
        Text('Tổng tiền: ${money(cart?['totalVnd'])}',style: Theme.of(context).textTheme.titleLarge),
        const Divider(height: 32),
        Text('Giao hàng',style: Theme.of(context).textTheme.titleMedium),
        if (addresses.isEmpty) const Text('Chưa có địa chỉ giao hàng.')
        else DropdownButtonFormField<String>(
          key: ValueKey(addressId),initialValue: addressId,isExpanded:true,
          decoration: const InputDecoration(labelText:'Chọn địa chỉ giao hàng'),
          items: [for (final a in addresses) DropdownMenuItem(value:itemId(a),
            child:Text('${asText(a['label'])} · ${asText(a['address'])}',overflow:TextOverflow.ellipsis))],
          onChanged: locked ? null : (v) => setState(() => addressId = v),
        ),
        for (final a in addresses.where((a) => itemId(a) == addressId))
          Text('${asText(a['recipient'])} · ${asText(a['phone'])}\n${asText(a['address'])}'),
        TextButton.icon(onPressed: locked ? null : widget.openAccount,icon:const Icon(Icons.edit_outlined),
          label:const Text('Quản lý địa chỉ / hóa đơn')),
        SwitchListTile(contentPadding:EdgeInsets.zero,title:const Text('Yêu cầu xuất hóa đơn'),
          value:wantsInvoice,onChanged:locked ? null : (v) => setState(() => wantsInvoice=v)),
        if (wantsInvoice) Text(asText(invoice?['legalName']).isEmpty || asText(invoice?['billingAddress']).isEmpty ?
          'Bổ sung tên đơn vị và địa chỉ xuất hóa đơn trong Tài khoản.' :
          [invoice?['legalName'],invoice?['taxCode'],invoice?['billingAddress'],invoice?['invoiceEmail']].whereType<String>().join('\n')),
        TextField(controller:notes,enabled:!locked,maxLength:1000,maxLines:3,
          decoration:const InputDecoration(labelText:'Ghi chú đơn hàng',border:OutlineInputBorder())),
        FilledButton(onPressed:ready ? submit : null,child: Text(quoteNotice==null?'Xác nhận đặt hàng':'Xác nhận lại đặt hàng')),
      ],
    ]);
  }
}

class _CartQuantityDialog extends StatefulWidget {
  const _CartQuantityDialog({required this.initial});
  final int initial;
  @override
  State<_CartQuantityDialog> createState() => _CartQuantityDialogState();
}

class _CartQuantityDialogState extends State<_CartQuantityDialog> {
  late final TextEditingController controller;
  int? get quantity {
    final value = controller.text.trim();
    if (!RegExp(r'^[0-9]{1,3}$').hasMatch(value)) return null;
    final parsed = int.tryParse(value);
    return parsed != null && parsed >= 1 && parsed <= 999 ? parsed : null;
  }

  @override
  void initState() {
    super.initState();
    final text = widget.initial.toString();
    controller = TextEditingController.fromValue(TextEditingValue(text: text,
      selection: TextSelection(baseOffset: 0, extentOffset: text.length)));
  }

  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  void save() {
    final value = quantity;
    if (value != null) Navigator.pop(context, value);
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
    title: const Text('Nhập số lượng'),
    content: TextField(key: const ValueKey('cart-quantity-input'), controller: controller,
      autofocus: true, selectAllOnFocus: true, keyboardType: TextInputType.number,
      textInputAction: TextInputAction.done, onChanged: (_) => setState(() {}),
      onSubmitted: (_) => save(),
      decoration: InputDecoration(labelText: 'Số lượng (1–999)',
        errorText: quantity == null ? 'Nhập số nguyên từ 1 đến 999' : null)),
    actions: [
      TextButton(onPressed: () => Navigator.pop(context), child: const Text('Hủy')),
      FilledButton(onPressed: quantity == null ? null : save, child: const Text('Lưu')),
    ],
  );
}

class CustomerOrdersTabs extends StatelessWidget {
  const CustomerOrdersTabs({super.key,required this.client,required this.sessionError,
    required this.openCart,this.initialOrderId,this.orderSerial=0,this.onOrderTargetConsumed});
  final void Function(String,int)? onOrderTargetConsumed;
  final int orderSerial;
  final OrderingClient client;
  final ValueChanged<AuthFailure> sessionError;
  final VoidCallback openCart;
  final String? initialOrderId;
  @override
  Widget build(BuildContext context) => RetainedTabs(labels:const ['Đơn','SP đã mua'],selectFirstSerial:orderSerial,pages:[
      OrdersPanel(client:client,sessionError:sessionError,openCart:openCart,initialOrderId:initialOrderId,
        orderSerial:orderSerial,onOrderTargetConsumed:onOrderTargetConsumed),
      PurchasedProductsPanel(client:client,sessionError:sessionError,openCart:openCart),
    ]);
}

class PurchasedProductsPanel extends StatefulWidget {
  const PurchasedProductsPanel({super.key,required this.client,required this.sessionError,required this.openCart});
  final OrderingClient client;
  final ValueChanged<AuthFailure> sessionError;
  final VoidCallback openCart;
  @override
  State<PurchasedProductsPanel> createState()=>_PurchasedProductsPanelState();
}
class _PurchasedProductsPanelState extends State<PurchasedProductsPanel> with RetainedReads<PurchasedProductsPanel> {
  @override
  AuthApi get retainedApi => widget.client.api;
  @override
  Set<ReadDomain> get retainedDomains => {ReadDomain.history};
  @override
  Duration get retainedTtl => const Duration(minutes: 5);
  @override
  bool get retainedBusy => busy;
  @override
  Future<void> reloadRetained() => load(retain:true);

  List<Map<String,dynamic>> products=[];
  int? next;
  int pages=1;
  bool busy=false;
  String? error;
  @override
  void initState(){super.initState();load();}
  void fail(Object e,{bool loading=false}){
    if(!mounted){
      return;
    }
    if(loading){
      setState(()=>error=authMessage(e));
    }else{
      tandoToast(context,authMessage(e),error:true);
    }
    if(e is AuthFailure&&e.invalidSession){
      widget.sessionError(e);
    }
  }
  Future<void> refresh()async{refreshReads(retainedApi,retainedDomains);await load(retain:true);}
  Future<void> load({bool more=false,bool retain=false})async{
    if(busy||(more&&next==null)){
      return;
    }
    retainedReadStarted();
    setState((){busy=true;error=null;});
    try{
      final reply=await retainedPages((offset)=>widget.client.call('orders/purchased-products',method:'POST',body:{'offset':offset}),'products',retain?pages:1,start:more?next!:0);
      final data=rows(reply.data['products']);
      retainedReadCheck();
      if(mounted){
        setState((){products=more?[...products,...data]:data;next=reply.data['nextOffset'] as int?;
          if(more){pages++;}else{if(!retain)pages=1;retainedReadSucceeded();}});
      }
    }catch(e){fail(e,loading:true);}
    finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
  }
  Future<void> add(Map<String,dynamic> item)async{
    if(busy||item['available']!=true||item['priceVnd'] is! int){
      return;
    }
    setState(()=>busy=true);
    try{
      await widget.client.add([{'productId':item['productId'],'variantId':item['variantId'],'quantity':1}]);
      if(mounted){
        tandoToast(context,'Đã thêm vào giỏ hàng.');
      }
    }catch(e){fail(e);}
    finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
  }
  @override
  Widget build(BuildContext context)=>RefreshIndicator(onRefresh:refresh,child:ListView(
    physics:const AlwaysScrollableScrollPhysics(),padding:const EdgeInsets.all(12),children:[
      TextButton.icon(onPressed:busy?null:widget.openCart,icon:const Icon(Icons.shopping_cart_outlined),label:const Text('Xem giỏ hàng')),
      if(busy)const LinearProgressIndicator(),
      if(error!=null)Text(error!),
      if(!busy&&error==null&&products.isEmpty)const Text('Chưa có sản phẩm đã mua.'),
      for(final p in products)Card(child:ListTile(
        title:Text(asText(p['name'])),
        subtitle:Text('${p['sku']}${asText(p['variantName']).isEmpty?'':' · ${p['variantName']}'}\nĐã mua: ${p['quantity']} ${p['unit']}\n${p['available']==true?(p['priceVnd']==null?'Chờ duyệt xem giá':'${money(p['priceVnd'])} / ${p['unit']}'):'Không còn bán'}'),
        trailing:IconButton(tooltip:'Thêm 1 vào giỏ',onPressed:busy||p['available']!=true||p['priceVnd'] is! int?null:()=>add(p),
          icon:const Icon(Icons.add_shopping_cart)),
      )),
      if(next!=null)TextButton(onPressed:busy?null:()=>load(more:true),child:const Text('Xem thêm')),
      TextButton(onPressed:busy?null:refresh,child:const Text('Tải lại')),
    ],
  ));
}

class OrdersPanel extends StatefulWidget {
  const OrdersPanel({super.key,required this.client,required this.sessionError,required this.openCart,
    this.initialOrderId,this.orderSerial=0,this.onOrderTargetConsumed});
  final void Function(String,int)? onOrderTargetConsumed;
  final int orderSerial;
  final OrderingClient client;
  final ValueChanged<AuthFailure> sessionError;
  final VoidCallback openCart;
  final String? initialOrderId;
  @override
  State<OrdersPanel> createState() => _OrdersPanelState();
}
class _OrdersPanelState extends State<OrdersPanel> with RetainedReads<OrdersPanel> {
  @override
  AuthApi get retainedApi => widget.client.api;
  @override
  Set<ReadDomain> get retainedDomains => {ReadDomain.orders, ReadDomain.history};
  @override
  Duration get retainedTtl => const Duration(seconds: 45);
  @override
  bool get retainedBusy => busy||_openingOrder;
  @override
  Future<void> reloadRetained() => load(retain:true);

  List<Map<String,dynamic>> orders = [];
  int? next;
  int pages=1;
  bool busy = false;
  String? error;
  String? _pendingOrder;
  bool _openingOrder = false;
  bool _shareDialogOpen = false;
  @override
  void initState() { super.initState();
    _pendingOrder=widget.initialOrderId;
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      if (!mounted) return;
      await load();
      _deliverOrder();
    });
  }
  @override
  void didUpdateWidget(covariant OrdersPanel oldWidget) {
    super.didUpdateWidget(oldWidget);
    if(oldWidget.orderSerial!=widget.orderSerial){
      _pendingOrder=widget.initialOrderId;
      WidgetsBinding.instance.addPostFrameCallback((_)=>_deliverOrder());
    }
  }
  @override
  void didChangeDependencies(){
    super.didChangeDependencies();
    if(TickerMode.of(context)) WidgetsBinding.instance.addPostFrameCallback((_)=>_deliverOrder());
  }
  void _deliverOrder(){
    if(!mounted||busy||_openingOrder||!retainedVisible)return;
    final id=_pendingOrder;
    if(id==null)return;
    _pendingOrder=null;
    _openingOrder=true;
    final serial=widget.orderSerial, consumed=widget.onOrderTargetConsumed;
    open({'id':id},onTargetConsumed:()=>consumed?.call(id,serial)).whenComplete((){
      _openingOrder=false;
      _deliverOrder();
      if(mounted)retainedFinished();
    });
  }
  void fail(Object e) {
    if (!mounted) return;
    setState(() => error = authMessage(e));
    if (e is AuthFailure && e.invalidSession) widget.sessionError(e);
  }
  Future<void> refresh()async{refreshReads(retainedApi,retainedDomains);await load(retain:true);}
  Future<void> load({bool more=false,bool retain=false}) async {
    if (busy || (more && next == null)) return;
    retainedReadStarted();
    setState(() {busy = true;error = null;});
    try {
      final result=await retainedPages((offset)=>widget.client.call('orders/search',method:'POST',body:{'offset':offset}),'orders',retain?pages:1,start:more?next!:0);
      final data = rows(result.data['orders']);
      retainedReadCheck();
      if (mounted) {
        setState(() {
          orders = more ? [...orders,...data] : data;
          next = result.data['nextOffset'] as int?;
          if(more){pages++;}else{if(!retain)pages=1;retainedReadSucceeded();}
        });
      }
    } catch (e) { fail(e); }
    finally { if (mounted) {setState(() => busy=false); _deliverOrder(); retainedFinished();} }
  }
  Future<void> open(Map<String,dynamic> summary,{VoidCallback? onTargetConsumed}) async {
    if (busy) return;
    setState(() {busy=true;error=null;});
    Map<String,dynamic>? order;
    try { order = row((await widget.client.call('orders/${itemId(summary)}')).data['order']); }
    catch(e) { fail(e); }
    finally { if(mounted) {setState(() => busy=false);retainedFinished();} }
    if (!mounted) return;
    // A disposed stack cannot consume a still-undelivered target. A live
    // attempt (including a displayed error) consumes only its own serial.
    onTargetConsumed?.call();
    if (order == null) return;
    final detail = order;
    final items = rows(detail['items']);
    final bill = detail['invoice'] == null ? null : row(detail['invoice']);
    final buy = await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
      title:SelectableText(asText(detail['code'])),
      content:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.start,children:[
        OrderStatusBadge(detail['status']),
        Text('${asText(detail['recipient'])} · ${asText(detail['phone'])}\n${asText(detail['address'])}'),
        if (bill != null) Text('Hóa đơn: ${[bill['legalName'],bill['taxCode'],bill['billingAddress'],bill['invoiceEmail']].whereType<String>().join(' · ')}'),
        if (asText(detail['notes']).isNotEmpty) Text('Ghi chú: ${asText(detail['notes'])}'),
        const Divider(),
        for(final item in items) ListTile(contentPadding:EdgeInsets.zero,title:Text(asText(item['name'])),
          subtitle:Text('${asText(item['sku'])} · ${item['quantity']} ${asText(item['unit'])} × ${money(item['unitPriceVnd'])}${lineConversion(item).isEmpty?'':'\n${lineConversion(item)}'}'),
          trailing:Text(money(item['lineTotalVnd']))),
        Text('Tổng: ${money(detail['totalVnd'])}'),
        if (detail['progress'] is List) _OrderProgress(client:widget.client,orderId:itemId(detail),
          initial:rows(detail['progress']),cursor:detail['progressNextCursor'] as String?,sessionError:widget.sessionError),
        const Text('Mua lại theo giá hiện hành; bỏ qua SP ngừng bán.'),
      ])),
      actions:[
        IconButton(tooltip:'Chia sẻ đơn',icon:const Icon(Icons.ios_share),
          onPressed:()=>showOrderShare(ctx,detail,admin:false)),
        TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Đóng')),
        FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Mua lại'))],
    ));
    if(mounted && buy == true) await reorder(detail);
  }
  Future<void> exportOrder(Map<String,dynamic> summary) async {
    if(busy)return;
    setState((){busy=true;error=null;});
    try{
      final detail=row((await widget.client.call('orders/${itemId(summary)}')).data['order']);
      if(mounted){
        setState(()=>_shareDialogOpen=true);
        await showOrderShare(context,detail,admin:false);
      }
    }catch(e){fail(e);}
    finally{if(mounted){setState((){busy=false;_shareDialogOpen=false;});_deliverOrder();retainedFinished();}}
  }
  Future<void> reorder(Map<String,dynamic> order) async {
    if (busy) return;
    setState(() {busy=true;error=null;});
    try {
      final cart = await widget.client.readCart();
      final reply = await widget.client.call('orders/${itemId(order)}/reorder',method:'POST',body:{'version':cart['version']});
      final skipped = reply.data['skipped'];
      if (!mounted) return;
      if (skipped is List && skipped.isNotEmpty) {
        await showDialog<void>(context:context,builder:(ctx)=>AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),title:const Text('Một số mặt hàng không thể mua lại'),
          content:SingleChildScrollView(child:Text(skipped.join('\n'))),
          actions:[TextButton(onPressed:()=>Navigator.pop(ctx),child:const Text('Xem giỏ hàng'))]));
      }
      if (mounted) {
        tandoToast(context,'Đã cập nhật giỏ hàng theo giá hiện hành.');
        widget.openCart();
      }
    } catch(e) {
      if (mounted) {
        tandoToast(context,authMessage(e),error:true);
        if(e is AuthFailure&&e.invalidSession){widget.sessionError(e);}
      }
    }
    finally { if(mounted) {setState(() => busy=false);retainedFinished();} }
  }
  @override
  Widget build(BuildContext context) => RefreshIndicator(onRefresh:refresh,child:ListView(
    physics:const AlwaysScrollableScrollPhysics(),padding:const EdgeInsets.all(16),children:[
      if(busy&&!_shareDialogOpen) const LinearProgressIndicator(),
      if(error != null) Text(error!),
      if(!busy && orders.isEmpty) const Text('Chưa có đơn hàng.'),
      for(final o in orders)Card(child:ListTile(title:OrderCodeLabel(o['code']),
        subtitle:Column(crossAxisAlignment:CrossAxisAlignment.start,mainAxisSize:MainAxisSize.min,children:[
          OrderStatusBadge(o['status']),
          const SizedBox(height:4),
          Text(orderTime(o['createdAt'])),
          Text(money(o['totalVnd'])),
        ]),
        trailing:IconButton(tooltip:'Chia sẻ đơn',icon:const Icon(Icons.ios_share),
          onPressed:busy?null:()=>exportOrder(o)),
        onTap:busy?null:()=>open(o))),
      if(next != null) TextButton(onPressed:busy?null:()=>load(more:true),child:const Text('Xem thêm')),
      TextButton(onPressed:busy?null:refresh,child:const Text('Tải lại')),
    ],
  ));
}

class _OrderProgress extends StatefulWidget {
  const _OrderProgress({required this.client,required this.orderId,required this.initial,
    required this.cursor,required this.sessionError});
  final OrderingClient client;
  final String orderId;
  final List<Map<String,dynamic>> initial;
  final String? cursor;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_OrderProgress> createState()=>_OrderProgressState();
}
class _OrderProgressState extends State<_OrderProgress>{
  late final events=List<Map<String,dynamic>>.of(widget.initial);
  late String? cursor=widget.cursor;
  bool busy=false;
  String? error;
  Future<void> more()async{
    final current=cursor;
    if(busy||current==null)return;
    setState((){busy=true;error=null;});
    try{
      final reply=await widget.client.call('orders/${widget.orderId}/progress',method:'POST',body:{'cursor':current});
      final page=rows(reply.data['progress']);
      final next=reply.data['progressNextCursor'] as String?;
      if(!mounted)return;
      setState((){
        final known=events.map((e)=>e['id']).toSet();
        events.addAll(page.where((e)=>known.add(e['id'])));
        cursor=next;
      });
    }catch(e){
      if(mounted){
        setState(()=>error=authMessage(e));
        if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);
      }
    }finally{if(mounted)setState(()=>busy=false);}
  }
  @override
  Widget build(BuildContext context)=>Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
    const Divider(),const Text('Tiến độ đơn hàng',style:TextStyle(fontWeight:FontWeight.bold)),
    for(final event in events)ListTile(contentPadding:EdgeInsets.zero,
      leading:const Icon(Icons.history),
      title:Align(alignment:Alignment.centerLeft,child:event['status']==event['previous']?
        const Text('Đã chỉnh sửa đơn'):OrderStatusBadge(event['status'])),
      subtitle:Text([orderTime(event['createdAt']),asText(event['note'])].where((x)=>x.isNotEmpty).join('\n'))),
    if(busy)const LinearProgressIndicator(),
    if(error!=null)Text(error!),
    if(cursor!=null)TextButton(onPressed:busy?null:more,child:const Text('Xem tiến độ cũ hơn')),
  ]);
}
