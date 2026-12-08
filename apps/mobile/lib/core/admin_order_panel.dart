import 'dart:async';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'admin_order_card.dart';
import 'order_presentation.dart';
import 'auth_api.dart';
import 'retained_tabs.dart';
import 'compact_ui.dart';
import 'admin_client.dart';
import 'manual_customer.dart';
import 'customer_actions.dart';
import 'order_share.dart';
import 'ui_feedback.dart';
import 'catalog_panel.dart';
import 'catalog_search.dart';
import 'catalog_packs.dart';
import 'catalog_panel.dart' as catalog show itemId;
import 'ordering_panel.dart';
export 'admin_client.dart';

const _statuses = ['NEW','CONFIRMED','DELIVERING','COMPLETED','CANCELLED'];
List<String> nextOrderStatuses(Object? status) => switch(status) {
  'NEW' => ['CONFIRMED','CANCELLED'],
  'CONFIRMED' => ['DELIVERING','CANCELLED'],
  'DELIVERING' => ['COMPLETED','CANCELLED'],
  _ => [],
};

class AdminOrdersPanel extends StatefulWidget {
  const AdminOrdersPanel({super.key,required this.client,required this.sessionError,this.initialOrderId,this.orderSerial=0,this.overview=false,this.openOrders,this.overviewHeader});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  final String? initialOrderId;
  final int orderSerial;
  final bool overview;
  final VoidCallback? openOrders;
  final Widget? overviewHeader;
  @override
  State<AdminOrdersPanel> createState()=>_AdminOrdersPanelState();
}
class _AdminOrdersPanelState extends State<AdminOrdersPanel> with RetainedReads<AdminOrdersPanel>{
  @override
  AuthApi get retainedApi => widget.client.api;
  @override
  Set<ReadDomain> get retainedDomains => {ReadDomain.orders, ReadDomain.history};
  @override
  Duration get retainedTtl => const {'COMPLETED','CANCELLED'}.contains(status)?const Duration(minutes: 5):const Duration(seconds: 45);
  @override
  bool get retainedBusy => busy||_openingOrder;
  @override
  Future<void> reloadRetained() => load(retain:true);

  final query=TextEditingController();
  List<Map<String,dynamic>> orders=[];
  String? status,error;
  String appliedQuery='';
  int? next;
  int pages=1;
  int? newCount;
  bool busy=false;
  String? _pendingOrder;
  bool _openingOrder=false;
  bool _shareDialogOpen=false;
  @override
  void initState(){
    super.initState();
    if(widget.overview) status='NEW';
    _pendingOrder=widget.initialOrderId;
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      if(!mounted)return;
      await load(retain:true);
      _deliverOrder();
    });
  }
  @override
  void didUpdateWidget(covariant AdminOrdersPanel oldWidget){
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
    open(id).whenComplete((){
      _openingOrder=false;
      _deliverOrder();
      if(mounted)retainedFinished();
    });
  }
  @override
  void dispose(){query.dispose();super.dispose();}
  void fail(Object e){
    if(!mounted)return;
    setState(()=>error=authMessage(e));
    if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);
  }
  Future<void> refresh()async{refreshReads(retainedApi,retainedDomains);await load(retain:true);}
  Future<void> load({bool more=false,bool retain=false})async{
    if(busy||(more&&next==null))return;
    retainedReadStarted();
    setState((){busy=true;error=null;});
    try{
      final filter=more||retain?appliedQuery:query.text.trim();
      final result=await retainedPages((offset)=>widget.client.call('orders/search',method:'POST',body:{
        'query':filter,'status':status,'offset':offset,
      }),'orders',retain?pages:1,start:more?next!:0);
      final items=rows(result.data['orders']);
      retainedReadCheck();
      if(!mounted)return;
      setState((){
        appliedQuery=filter;orders=more?[...orders,...items]:items;
        next=result.data['nextOffset'] as int?;newCount=result.data['newCount'] as int?;
        if(more){pages++;}else{if(!retain)pages=1;retainedReadSucceeded();}
      });
    }catch(e){fail(e);}
    finally{if(mounted){setState(()=>busy=false);_deliverOrder();retainedFinished();}}
  }
  Future<void> open(String id)async{
    if(busy)return;
    setState((){busy=true;error=null;});
    Map<String,dynamic>? detail;
    try{detail=row((await widget.client.call('orders/$id')).data['order']);}
    catch(e){fail(e);}
    finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
    if(!mounted||detail==null)return;
    final order=detail;
    await showDialog<void>(context:context,barrierDismissible:false,builder:(_)=>_AdminOrderDialog(
      initial:order,client:widget.client,sessionError:widget.sessionError));
    if(mounted)await load(retain:true);
  }
  Future<void> exportOrder(String id)async{
    if(busy)return;
    setState(()=>busy=true);
    try{
      final order=row((await widget.client.call('orders/$id/export')).data['order']);
      if(mounted){
        setState(()=>_shareDialogOpen=true);
        await showOrderShare(context,order,admin:true);
      }
    }catch(e){fail(e);}finally{if(mounted){setState((){busy=false;_shareDialogOpen=false;});_deliverOrder();retainedFinished();}}
  }
  Future<void> createOrder()async{
    final created=await Navigator.of(context).push<String>(MaterialPageRoute(builder:(_)=>_DirectOrderPage(client:widget.client,sessionError:widget.sessionError)));
    if(mounted&&created!=null)await load(retain:true);
  }
  @override
  Widget build(BuildContext context)=>RefreshIndicator(onRefresh:refresh,child:ListView(
    physics:const AlwaysScrollableScrollPhysics(),padding:const EdgeInsets.all(12),children:[
      if(widget.overviewHeader!=null)widget.overviewHeader!,
      if(widget.overview)Card(child:ListTile(leading:const Icon(Icons.receipt_long),
        title:const Text('Đơn mới chờ xác nhận'),
        trailing:Text(newCount?.toString()??'—',style:Theme.of(context).textTheme.headlineSmall),
        onTap:widget.openOrders))
      else ...[
        CompactPair(firstFlex:3,secondFlex:2,
          first:TextField(key:const ValueKey('orders-query'),controller:query,enabled:!busy,maxLength:100,
            onSubmitted:(_)=>load(),decoration:InputDecoration(labelText:'Tìm đơn / cửa hàng / SĐT',counterText:'',
              suffixIcon:IconButton(tooltip:'Tìm đơn',onPressed:busy?null:()=>load(),icon:const Icon(Icons.search)))),
          second:DropdownButtonFormField<String>(key:ValueKey(status),initialValue:status??'',isExpanded:true,
            decoration:const InputDecoration(labelText:'Trạng thái'),
            items:[const DropdownMenuItem(value:'',child:Text('Tất cả')),
              for(final s in _statuses)DropdownMenuItem(value:s,
                child:Text(orderStatus(s),maxLines:1,overflow:TextOverflow.ellipsis))],
            onChanged:busy?null:(v){setState(()=>status=v==''?null:v);load();})),
        const SizedBox(height:12),
        CompactPair(crossAxisAlignment:CrossAxisAlignment.center,
          first:OutlinedButton(key:const ValueKey('orders-new'),
            style:OutlinedButton.styleFrom(minimumSize:const Size(0,48),padding:const EdgeInsets.symmetric(horizontal:8,vertical:8)),
            onPressed:busy?null:(){setState(()=>status='NEW');load();},
            child:Text('Đơn mới · ${newCount??"—"}',textAlign:TextAlign.center)),
          second:FilledButton.icon(key:const ValueKey('orders-create'),
            style:FilledButton.styleFrom(minimumSize:const Size(0,48),padding:const EdgeInsets.symmetric(horizontal:8,vertical:8)),
            onPressed:busy?null:createOrder,icon:const Icon(Icons.add),
            label:const Text('Tạo đơn'))),
        const SizedBox(height:8),
      ],
      if(busy&&!_shareDialogOpen)const LinearProgressIndicator(),
      if(error!=null)Text(error!),
      if(!busy&&error==null&&orders.isEmpty)const Padding(padding:EdgeInsets.all(16),child:Text('Không có đơn hàng.')),
      for(final order in orders)AdminOrderCard(
        order:order,onOpen:busy?null:()=>open(itemId(order)),
        onExport:busy?null:()=>exportOrder(itemId(order)),
        onZalo:busy||order['customer'] is! Map||contactNumber(row(order['customer'])['zalo'])==null
          ?null:()=>openContact(context,contactNumber(row(order['customer'])['zalo'])!,'zalo'),
      ),
      if(next!=null)TextButton(onPressed:busy?null:()=>load(more:true),child:const Text('Xem thêm')),
      TextButton.icon(onPressed:busy?null:refresh,icon:const Icon(Icons.refresh),label:const Text('Tải lại')),
    ],
  ));
}

class _AdminOrderDialog extends StatefulWidget{
  const _AdminOrderDialog({required this.initial,required this.client,required this.sessionError});
  final Map<String,dynamic> initial;
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_AdminOrderDialog> createState()=>_AdminOrderDialogState();
}
class _AdminOrderDialogState extends State<_AdminOrderDialog>{
  late Map<String,dynamic> detail=widget.initial;
  bool busy=false;
  String? pendingAction;
  Map<String,Object?>? pending;
  String get id=>itemId(detail);
  bool get locked=>busy||pending!=null;
  void fail(Object e){
    if(!mounted)return;
    tandoToast(context,authMessage(e),error:true);
    if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);
  }
  Future<void> refresh()async{
    if(busy)return;
    setState(()=>busy=true);
    try{
      refreshReads(widget.client.api,{ReadDomain.orders});
      final fresh=row((await widget.client.call('orders/$id')).data['order']);
      if(mounted)setState((){detail=fresh;pending=null;pendingAction=null;});
    }catch(e){fail(e);}
    finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> sendPending()async{
    if(busy||pending==null||pendingAction==null)return;
    setState(()=>busy=true);
    try{
      final reply=await widget.client.call('orders/$id/$pendingAction',method:'POST',body:pending);
      if(mounted){
        setState((){detail={...detail,...row(reply.data['order'])};pending=null;pendingAction=null;});
        tandoToast(context,'Đã cập nhật đơn hàng.');
      }
    }catch(e){
      // Keep the identical idempotency key/body after an uncertain response.
      if(e is AuthFailure&&e.status>=400&&e.status<500){pending=null;pendingAction=null;}
      fail(e);
    }finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> change(String action,Map<String,Object?> body)async{
    if(locked)return;
    setState((){
      pendingAction=action;pending={'operationId':operationId(),'revision':detail['revision'],...body};
    });
    await sendPending();
  }
  Future<void> status(String value)async{
    final reason=await showDialog<String>(context:context,barrierDismissible:false,builder:(_)=>_ReasonDialog(status:value));
    if(mounted&&reason!=null)await change('status',{'status':value,'reason':reason});
  }
  Future<void> edit()async{
    final result=await showDialog<Map<String,Object?>>(context:context,barrierDismissible:false,builder:(_)=>_OrderEditDialog(
      items:rows(detail['items']),client:widget.client,sessionError:widget.sessionError));
    if(mounted&&result!=null)await change('edit',result);
  }
  Future<void> copyCode()async{
    try{
      await Clipboard.setData(ClipboardData(text:asText(detail['code'])));
      if(mounted)tandoToast(context,'Đã sao chép mã đơn.');
    }catch(_){if(mounted)tandoToast(context,'Không sao chép được mã đơn.',error:true);}
  }
  Widget section(String title)=>Padding(padding:const EdgeInsets.only(top:8,bottom:5),
    child:Text(title,style:Theme.of(context).textTheme.labelLarge?.copyWith(
      color:Theme.of(context).colorScheme.onSurfaceVariant,fontWeight:FontWeight.w700)));
  Widget field(String label,Object? value){
    final text=asText(value).trim();
    if(text.isEmpty)return const SizedBox.shrink();
    return Padding(padding:const EdgeInsets.symmetric(vertical:3),child:Text.rich(TextSpan(
      style:Theme.of(context).textTheme.bodyMedium,children:[
        TextSpan(text:'$label: ',style:TextStyle(color:Theme.of(context).colorScheme.onSurfaceVariant)),
        TextSpan(text:text),
      ])));
  }
  @override
  Widget build(BuildContext context){
    final bill=detail['invoice']==null?null:row(detail['invoice']);
    final customer=detail['customer']==null?null:row(detail['customer']);
    return PopScope(canPop:!busy,child:AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
      title:Row(children:[
        Expanded(child:SelectableText(asText(detail['code']),style:Theme.of(context).textTheme.titleLarge)),
        IconButton(tooltip:'Sao chép mã đơn',onPressed:copyCode,icon:const Icon(Icons.copy_outlined)),
      ]),
      content:SizedBox(width:560,child:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.stretch,children:[
        Wrap(spacing:8,runSpacing:4,crossAxisAlignment:WrapCrossAlignment.center,children:[
          OrderStatusBadge(detail['status']),Text(orderTime(detail['createdAt'])),
        ]),
        const Divider(),
        section(orderStoreName(detail).isNotEmpty?'CỬA HÀNG':'KHÁCH HÀNG'),
        Text(orderCustomerTitle(detail),style:Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight:FontWeight.w700)),
        if(orderStoreName(detail).isNotEmpty)field('Chủ cửa hàng',orderOwnerName(detail)),
        const Divider(),
        section('THÔNG TIN GIAO HÀNG'),
        field('Người nhận',detail['recipient']),
        field('Điện thoại',detail['phone']),
        field('Địa chỉ',detail['address']),
        if(orderMapUri(detail)!=null)Align(alignment:Alignment.centerLeft,child:TextButton.icon(
          onPressed:locked?null:()=>openDirections(context,[detail]),
          icon:const Icon(Icons.map_outlined),label:Text(hasGps(detail)?'Mở Google Maps':'Tìm địa chỉ trên Google Maps'))),
        if(asText(detail['notes']).trim().isNotEmpty)Container(
          padding:const EdgeInsets.all(10),
          decoration:BoxDecoration(color:Theme.of(context).colorScheme.surfaceContainerHighest,borderRadius:BorderRadius.circular(8)),
          child:field('Ghi chú',detail['notes'])),
        const Divider(),
        section('SẢN PHẨM · ${rows(detail['items']).length} MẶT HÀNG'),
        for(final i in rows(detail['items']))Padding(
          padding:const EdgeInsets.symmetric(vertical:6),
          child:Row(crossAxisAlignment:CrossAxisAlignment.start,children:[
            Expanded(child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
              Text(asText(i['name']),style:const TextStyle(fontWeight:FontWeight.w600)),
              if(lineConversion(i).isNotEmpty)Text(lineConversion(i)),
              Text('${i['sku']} · ${i['quantity']} ${i['unit']} × ${money(i['unitPriceVnd'])}',
                style:Theme.of(context).textTheme.bodySmall),
            ])),const SizedBox(width:8),
            Flexible(child:Align(alignment:Alignment.topRight,child:Text(money(i['lineTotalVnd']),
              style:const TextStyle(fontWeight:FontWeight.w600),textAlign:TextAlign.right))),
          ])),
        const Divider(),
        Row(children:[
          const Expanded(child:Text('TỔNG CỘNG',style:TextStyle(fontWeight:FontWeight.w700))),
          Flexible(child:Align(alignment:Alignment.centerRight,child:Text(money(detail['totalVnd']),
            textAlign:TextAlign.right,style:Theme.of(context).textTheme.titleLarge?.copyWith(
              fontWeight:FontWeight.w800,color:Theme.of(context).colorScheme.primary)))),
        ]),
        if(bill!=null)ExpansionTile(tilePadding:EdgeInsets.zero,childrenPadding:const EdgeInsets.only(bottom:8),
          title:const Text('Thông tin hóa đơn'),leading:const Icon(Icons.receipt_long_outlined),
          expandedCrossAxisAlignment:CrossAxisAlignment.start,
          children:[field('Tên pháp lý',bill['legalName']),field('Mã số thuế',bill['taxCode']),
            field('Địa chỉ hóa đơn',bill['billingAddress']),field('Email hóa đơn',bill['invoiceEmail'])]),
        TextButton.icon(onPressed:busy?null:()=>showDialog<void>(context:context,builder:(_)=>_AuditDialog(
          client:widget.client,id:id,sessionError:widget.sessionError)),
          icon:const Icon(Icons.history),label:const Text('Lịch sử chỉnh sửa')),
        const Divider(),
        Wrap(spacing:8,runSpacing:4,crossAxisAlignment:WrapCrossAlignment.center,children:[
          if(contactNumber(detail['phone'])!=null)IconButton(tooltip:'Gọi người nhận',
            onPressed:locked?null:()=>openContact(context,contactNumber(detail['phone'])!,'call'),icon:const Icon(Icons.phone_outlined)),
          if(customer!=null&&contactNumber(customer['zalo'])!=null)
            AdminOrderAction(zalo:true,onPressed:locked?null:()=>openContact(context,contactNumber(customer['zalo'])!,'zalo')),
          AdminOrderAction(zalo:false,onPressed:locked?null:()=>showOrderShare(context,detail,admin:true)),
          if(['NEW','CONFIRMED'].contains(detail['status']))OutlinedButton.icon(onPressed:locked?null:edit,
            icon:const Icon(Icons.edit),label:const Text('Sửa đơn')),
        ]),
        if(busy)const LinearProgressIndicator(),
        if(pending!=null)...[
          const Text('Chưa rõ máy chủ đã lưu hay chưa. Gửi lại cùng yêu cầu hoặc tải lại đơn để kiểm tra.'),
          TextButton(onPressed:busy?null:sendPending,child:const Text('Thử lại yêu cầu')),
        ],
        TextButton(onPressed:busy?null:refresh,child:const Text('Tải lại đơn')),
      ]))),
      actions:[
        for(final s in nextOrderStatuses(detail['status']))
          s=='CANCELLED'?TextButton(onPressed:locked?null:()=>status(s),
            style:TextButton.styleFrom(foregroundColor:Theme.of(context).colorScheme.error),child:const Text('Hủy đơn')):
            FilledButton(onPressed:locked?null:()=>status(s),child:Text(s=='CONFIRMED'?'Xác nhận đơn':s=='DELIVERING'?'Bắt đầu giao':'Hoàn thành')),
        TextButton(onPressed:busy?null:()=>Navigator.pop(context),child:const Text('Đóng')),
      ],
    ));
  }
}
class _ReasonDialog extends StatefulWidget{
  const _ReasonDialog({required this.status});
  final String status;
  @override
  State<_ReasonDialog> createState()=>_ReasonDialogState();
}
class _ReasonDialogState extends State<_ReasonDialog>{
  final reason=TextEditingController();
  @override
  void dispose(){reason.dispose();super.dispose();}
  @override
  Widget build(BuildContext context)=>AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
    title:Text(widget.status=='CANCELLED'?'Hủy đơn hàng':orderStatus(widget.status)),
    content:TextField(controller:reason,maxLength:500,maxLines:3,onChanged:(_)=>setState((){}),
      decoration:InputDecoration(labelText:widget.status=='CANCELLED'?'Lý do hủy (khách nhìn thấy)':'Ghi chú nội bộ (bắt buộc)')),
    actions:[TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Quay lại')),
      FilledButton(onPressed:reason.text.trim().isEmpty?null:()=>Navigator.pop(context,reason.text.trim()),child:const Text('Xác nhận'))],
  );
}
class _LineDraft{
  _LineDraft(this.itemId,this.productId,this.variantId,this.sku,this.name,this.unit,int quantity,int price,{this.unitsPerCarton,this.baseProductId})
    :catalogPrice=price,quantity=TextEditingController(text:'$quantity'),price=TextEditingController(text:'$price');
  factory _LineDraft.existing(Map<String,dynamic> x)=>_LineDraft(catalog.itemId(x),x['productId'] as String?,x['variantId'] as String?,
    asText(x['sku']),asText(x['name']),asText(x['unit']),x['quantity'] as int,x['unitPriceVnd'] as int,
    unitsPerCarton:x['unitsPerCarton'] is int?x['unitsPerCarton'] as int:null);
  final String? itemId,productId,variantId;
  String sku,name,unit;
  int? unitsPerCarton;
  int catalogPrice;
  final String? baseProductId;
  final TextEditingController quantity,price;
  String get conversion=>orderConversion(q,unit,unitsPerCarton);
  int? get q=>int.tryParse(quantity.text.trim());
  int? get p=>int.tryParse(price.text.trim());
  bool get valid=>q!=null&&q!>=1&&q!<=999&&p!=null&&p!>=0&&p!<=1000000000000;
  Map<String,Object?> data()=>{'itemId':itemId,'productId':productId,'variantId':variantId,'quantity':q,'unitPriceVnd':p,if(itemId==null)'expectedQuote':{
    'sku':sku,'unit':unit,'unitPriceVnd':catalogPrice,'unitsPerCarton':unitsPerCarton}};
  void dispose(){quantity.dispose();price.dispose();}
}
class _OrderEditDialog extends StatefulWidget{
  const _OrderEditDialog({required this.items,required this.client,required this.sessionError});
  final List<Map<String,dynamic>> items;
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_OrderEditDialog> createState()=>_OrderEditDialogState();
}
class _OrderEditDialogState extends State<_OrderEditDialog>{
  late final lines=widget.items.map(_LineDraft.existing).toList();
  final reason=TextEditingController();
  bool get valid=>lines.isNotEmpty&&lines.every((x)=>x.valid)&&reason.text.trim().isNotEmpty&&total<=9007199254740991;
  int get total=>lines.fold(0,(sum,x)=>sum+(x.valid?x.q!*x.p!:0));
  @override
  void dispose(){reason.dispose();for(final x in lines){x.dispose();}super.dispose();}
  Future<void> add()async{
    final picked=await showDialog<_LineDraft>(context:context,builder:(_)=>_OrderProductPicker(client:widget.client,sessionError:widget.sessionError));
    if(picked==null)return;
    if(!mounted){picked.dispose();return;}
    if(lines.any((x)=>x.productId==picked.productId&&x.variantId==picked.variantId)){
      picked.dispose();tandoToast(context,'Mặt hàng đã có trong đơn. Sửa số lượng tại dòng hiện có.',error:true);return;
    }
    setState(()=>lines.add(picked));
  }
  @override
  Widget build(BuildContext context)=>AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),title:const Text('Chỉnh sửa đơn hàng'),
    content:SizedBox(width:560,child:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
      for(final x in lines)Card(key:ObjectKey(x),child:Padding(padding:const EdgeInsets.all(8),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
        Row(children:[Expanded(child:Text('${x.name}\n${x.sku} · ${x.unit}')),
          IconButton(tooltip:'Bỏ mặt hàng',onPressed:(){setState(()=>lines.remove(x));WidgetsBinding.instance.addPostFrameCallback((_)=>x.dispose());},icon:const Icon(Icons.delete_outline))]),
        Row(children:[
          Expanded(child:TextField(controller:x.quantity,keyboardType:TextInputType.number,onChanged:(_)=>setState((){}),
            decoration:const InputDecoration(labelText:'Số lượng'))),
          const SizedBox(width:8),
          Expanded(child:TextField(controller:x.price,readOnly:widget.client.staff,keyboardType:TextInputType.number,onChanged:(_)=>setState((){}),
            decoration:const InputDecoration(labelText:'Đơn giá (đ)'))),
        ]),
        if(x.conversion.isNotEmpty)Text(x.conversion),
          if(x.valid)Text('Thành tiền: ${money(x.q!*x.p!)}'),
      ]))),
      TextButton.icon(onPressed:lines.length>=40?null:add,icon:const Icon(Icons.add),label:const Text('Thêm mặt hàng')),
      Text('Tổng mới: ${money(total)}',style:Theme.of(context).textTheme.titleLarge),
      TextField(controller:reason,maxLength:500,maxLines:3,onChanged:(_)=>setState((){}),decoration:const InputDecoration(labelText:'Lý do chỉnh sửa (bắt buộc)')),
    ]))),
    actions:[TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Hủy')),
      FilledButton(onPressed:valid?()=>Navigator.pop(context,{'reason':reason.text.trim(),'items':lines.map((x)=>x.data()).toList()}):null,child:const Text('Lưu thay đổi'))],
  );
}

class _DirectOrderPage extends StatefulWidget{
  const _DirectOrderPage({required this.client,required this.sessionError});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_DirectOrderPage> createState()=>_DirectOrderPageState();
}
class _DirectOrderPageState extends State<_DirectOrderPage>{
  Map<String,dynamic>? customer;
  String? addressId;
  final recipient=TextEditingController(),phone=TextEditingController(),address=TextEditingController(),notes=TextEditingController();
  final lines=<_LineDraft>[];
  bool invoice=false,busy=false;
  String? error;
  Map<String,Object?>? pending;
  List<Map<String,dynamic>> get addresses=>customer?['addresses'] is List?rows(customer!['addresses']):[];
  int get total=>lines.fold(0,(sum,x)=>sum+(x.valid?x.q!*x.p!:0));
  bool get valid=>customer!=null&&recipient.text.trim().isNotEmpty&&lines.isNotEmpty&&lines.every((x)=>x.valid)&&total<=9007199254740991;
  bool get enabled=>!busy&&pending==null;
  @override
  void dispose(){
    for(final c in [recipient,phone,address,notes]){c.dispose();}
    for(final x in lines){x.dispose();}
    super.dispose();
  }
  void selectAddress(String? id){
    addressId=id;
    final found=addresses.where((a)=>a['id']==id).firstOrNull;
    recipient.text=asText(found?['recipient']??customer?['name']);
    phone.text=asText(found?['phone']??customer?['phone']);
    address.text=asText(found?['address']);
  }
  Future<void> choose()async{
    final c=await pickOrderCustomer(context,widget.client,widget.sessionError);
    if(!mounted||c==null)return;
    setState((){
      customer=c;invoice=false;
      selectAddress(addresses.isEmpty?null:itemId(addresses.first));
    });
  }
  Future<void> add()async{
    final picked=await showDialog<_LineDraft>(context:context,builder:(_)=>_OrderProductPicker(client:widget.client,sessionError:widget.sessionError));
    if(picked==null)return;
    if(!mounted){picked.dispose();return;}
    if(lines.any((x)=>x.productId==picked.productId&&x.variantId==picked.variantId)){
      picked.dispose();tandoToast(context,'Mặt hàng đã có. Sửa số lượng tại dòng hiện có.',error:true);return;
    }
    setState(()=>lines.add(picked));
  }
  Future<void> reloadQuotes()async{
    final api=widget.client.api;
    if(api is SessionManager){api.invalidateReads({ReadDomain.products});}
    // Collect all fresh values before changing the draft. No partial refresh.
    final fresh=<(_LineDraft,String,String,int,int?)>[];
    for(final x in lines){
      final p=row((await widget.client.call('catalog/products/${x.baseProductId??x.productId}')).data['product']);
      if(p['active']!=true||p['groupActive']==false){throw const AuthFailure('product_unavailable',400);}
      if(x.baseProductId!=null){
        final pack=catalogPackRows(p).where((v)=>v['productId']==x.productId).firstOrNull;
        if(pack==null||pack['priceVnd'] is! int){throw const AuthFailure('product_unavailable',400);}
        fresh.add((x,asText(pack['sku']),asText(pack['unit']),pack['priceVnd'] as int,pack['unitsPerCarton'] as int));
      }else{
        final v=x.variantId==null?null:rows(p['variants']??[]).where((v)=>v['id']==x.variantId&&v['active']==true).firstOrNull;
        if((x.variantId!=null&&v==null)||!catalogRetailOrderable(p,v)){throw const AuthFailure('product_unavailable',400);}
        final price=v?['priceVnd']??p['priceVnd'];
        if(price is! int){throw const AuthFailure('product_unavailable',400);}
        fresh.add((x,asText(v?['sku']??p['sku']),asText(p['unit']),price,null));
      }
    }
    if(!mounted)return;
    setState((){
      for(final (x,sku,unit,price,factor) in fresh){
        if(x.catalogPrice!=price||x.unitsPerCarton!=factor||x.unit!=unit||x.sku!=sku){
          x.sku=sku;x.unit=unit;x.unitsPerCarton=factor;x.catalogPrice=price;x.price.text='$price';
        }
      }
      error='Đã tải giá và quy cách mới. Kiểm tra từng dòng rồi xác nhận lại.';
    });
  }
  Future<void> submit()async{
    if(busy||(!valid&&pending==null))return;
    if(pending==null){
      final yes=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
        title:const Text('Xác nhận tạo đơn'),
        content:Text('${asText(customer!['name'])}\n${lines.length} mặt hàng · ${money(total)}\nĐơn sẽ được lưu ở trạng thái mới.'),
        actions:[TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Kiểm tra lại')),
          FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Xác nhận'))]));
      if(!mounted||yes!=true)return;
      pending={'operationId':operationId(),'customerId':itemId(customer!),'addressId':addressId,
        'recipient':recipient.text.trim(),'phone':phone.text.trim(),'address':address.text.trim(),
        'invoice':invoice,'notes':notes.text.trim(),'items':lines.map((x)=>x.data()).toList()};
    }
    setState((){busy=true;error=null;});
    try{
      final order=row((await widget.client.call('orders/create',method:'POST',body:pending!)).data['order']);
      if(!mounted)return;
      tandoToast(context,'Đã tạo đơn hàng.');
      Navigator.pop(context,itemId(order));
    }catch(e){
      if(!mounted)return;
      setState((){
        error=authMessage(e);
        if(e is AuthFailure&&e.status>=400&&e.status<500){pending=null;}
      });
      if(e is AuthFailure&&e.invalidSession){widget.sessionError(e);}
      if(e is AuthFailure&&e.code=='order_price_changed'){
        try{await reloadQuotes();}catch(refreshError){
          if(mounted)setState(()=>error='Không tải được giá/quy cách mới. Hãy bỏ mặt hàng cũ và chọn lại. ${authMessage(refreshError)}');
        }
      }
    }finally{if(mounted)setState(()=>busy=false);}
  }
  @override
  Widget build(BuildContext context){
    final c=customer;
    final invoiceInfo=c?['invoice'];
    final hasInvoice=invoiceInfo is Map&&asText(invoiceInfo['legalName']).isNotEmpty&&asText(invoiceInfo['billingAddress']).isNotEmpty;
    return PopScope(canPop:enabled,child:Scaffold(
      appBar:AppBar(title:const Text('Tạo đơn hàng')),
      body:ListView(padding:const EdgeInsets.all(12),children:[
        OutlinedButton.icon(onPressed:enabled?choose:null,icon:const Icon(Icons.person_search),
          label:Text(c==null?'Chọn hoặc thêm khách hàng':asText(c['name']))),
        if(c!=null)...[
          Text(customerAccountLabel(c)),
          const SizedBox(height:12),
          DropdownButtonFormField<String>(key:ValueKey('${itemId(c)}:${addressId??""}'),initialValue:addressId??'',isExpanded:true,
            decoration:const InputDecoration(labelText:'Địa chỉ giao hàng'),
            items:[const DropdownMenuItem(value:'',child:Text('Nhận trực tiếp / nhập địa chỉ')),
              for(final a in addresses)DropdownMenuItem(value:itemId(a),child:Text(asText(a['label']),maxLines:1,overflow:TextOverflow.ellipsis))],
            onChanged:enabled?(v)=>setState(()=>selectAddress(v==null||v.isEmpty?null:v)):null),
          const SizedBox(height:12),
          CompactPair(first:TextField(controller:recipient,enabled:enabled&&addressId==null,maxLength:120,onChanged:(_)=>setState((){}),
            decoration:const InputDecoration(labelText:'Người nhận *',counterText:'')),
            second:TextField(controller:phone,enabled:enabled&&addressId==null,maxLength:32,keyboardType:TextInputType.phone,
              decoration:const InputDecoration(labelText:'Điện thoại',counterText:''))),
          const SizedBox(height:12),
          TextField(controller:address,enabled:enabled&&addressId==null,maxLength:500,maxLines:2,
            decoration:const InputDecoration(labelText:'Địa chỉ (nếu giao hàng)',counterText:'')),
          if(hasInvoice)CheckboxListTile(value:invoice,onChanged:enabled?(v)=>setState(()=>invoice=v??false):null,
            title:const Text('Dùng thông tin xuất hóa đơn đã lưu')),
        ],
        const Divider(),
        for(final x in lines)Card(key:ObjectKey(x),child:Padding(padding:const EdgeInsets.all(8),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
          Row(children:[Expanded(child:Text('${x.name}\n${x.sku} · ${x.unit}')),
            IconButton(tooltip:'Bỏ mặt hàng',onPressed:enabled?(){
              setState(()=>lines.remove(x));WidgetsBinding.instance.addPostFrameCallback((_)=>x.dispose());
            }:null,icon:const Icon(Icons.delete_outline))]),
          Row(children:[
            Expanded(child:TextField(controller:x.quantity,enabled:enabled,keyboardType:TextInputType.number,
              onChanged:(_)=>setState((){}),decoration:const InputDecoration(labelText:'Số lượng'))),
            const SizedBox(width:8),
            Expanded(child:TextField(controller:x.price,enabled:enabled,readOnly:widget.client.staff,keyboardType:TextInputType.number,
              onChanged:(_)=>setState((){}),decoration:const InputDecoration(labelText:'Đơn giá (đ)'))),
          ]),
          if(x.conversion.isNotEmpty)Text(x.conversion),
          if(x.valid)Text('Thành tiền: ${money(x.q!*x.p!)}'),
        ]))),
        OutlinedButton.icon(onPressed:enabled&&lines.length<40?add:null,icon:const Icon(Icons.add),label:const Text('Thêm mặt hàng')),
        const SizedBox(height:12),
        TextField(controller:notes,enabled:enabled,maxLength:1000,maxLines:2,decoration:const InputDecoration(labelText:'Ghi chú',counterText:'')),
        if(error!=null)Text(error!),
        if(pending!=null&&!busy)const Text('Chưa xác định kết quả. Thử lại cùng yêu cầu, không lập đơn mới.'),
        if(busy)const LinearProgressIndicator(),
      ]),
      bottomNavigationBar:SafeArea(child:Padding(padding:const EdgeInsets.all(12),child:Row(children:[
        Expanded(child:Text('Tổng: ${money(total)}',style:Theme.of(context).textTheme.titleMedium)),
        FilledButton(onPressed:!busy&&(valid||pending!=null)?submit:null,child:Text(pending!=null?'Thử lại':'Tạo đơn')),
      ]))),
    ));
  }
}

class _OrderProductPicker extends StatefulWidget{
  const _OrderProductPicker({required this.client,required this.sessionError});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_OrderProductPicker> createState()=>_OrderProductPickerState();
}
class _OrderProductPickerState extends State<_OrderProductPicker>{
  final query=TextEditingController();
  List<Map<String,dynamic>> products=[],groups=[];
  Map<String,dynamic>? detail;
  int? next;
  String applied='';
  String? error,groupId;
  bool busy=false,reading=false,queued=false;
  Timer? searchTimer;
  CatalogSearch? activeSearch;
  final indexFlight=CatalogIndexFlight();
  CatalogReadRequest? readRequest;
  bool groupsLoading=false,groupsFailed=false,serverMode=false;
  bool get blocked=>busy||queued||query.text.trim()!=applied;
  @override
  void initState(){super.initState();unawaited(load());unawaited(loadGroups());}
  // The group list is optional UI metadata, not a prerequisite for selling.
  Future<void> loadGroups()async{
    if(groupsLoading)return;
    setState((){groupsLoading=true;groupsFailed=false;});
    try{
      final found=rows((await catalogCall('groups')).data['groups']).where((g)=>g['active']==true).toList();
      for(final g in found){itemId(g);}
      if(mounted)setState(()=>groups=found);
    }catch(e){
      if(mounted){
        setState(()=>groupsFailed=true);
        if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);
      }
    }finally{
      if(mounted)setState(()=>groupsLoading=false);
    }
  }
  void resetResults(){
    activeSearch=null;products=[];next=null;detail=null;
  }
  @override
  void dispose(){
    searchTimer?.cancel();readRequest?.cancel();indexFlight.close();
    query.dispose();super.dispose();
  }
  void fail(Object e){if(!mounted)return;setState(()=>error=authMessage(e));if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);}
  void schedule({bool immediate=false}){
    searchTimer?.cancel();readRequest?.cancel();
    setState(()=>queued=true);
    if(immediate){runSearch();}else{searchTimer=Timer(const Duration(milliseconds:200),runSearch);}
  }
  void runSearch(){if(mounted&&queued&&!busy)unawaited(load());}
  void changeGroup(String? id){setState((){groupId=id;resetResults();});schedule(immediate:true);}
  Future<AuthReply> catalogCall(String path,{String method='GET',Map<String,Object?>? body})=>
    widget.client.call('catalog/$path',method:method,body:body);
  Future<void> load({bool more=false})async{
    if(busy||(more&&(next==null||activeSearch==null||blocked)))return;
    if(!more){searchTimer?.cancel();queued=false;}
    final request=CatalogReadRequest();
    readRequest=request;
    setState((){
      if(!more)resetResults();
      busy=true;reading=true;error=null;detail=null;
    });
    try{
      final term=more?applied:query.text.trim();
      final group=groupId;
      final search=more?activeSearch!:CatalogSearch(widget.client.api,catalogCall,
        token:widget.client.token,startWithServer:serverMode,indexFlight:indexFlight);
      final reply=await search.page(query:term,groupId:group,offset:more?next!:0,sellableOnly:true,request:request);
      request.check();
      final data=rows(reply.data['products']);
      if(mounted&&term==query.text.trim()){
        setState((){
          activeSearch=search;serverMode=search.usingServerFallback;
          products=more?[...products,...data]:data;applied=term;next=reply.data['nextOffset'] as int?;
        });
      }
    }on CatalogSearchSuperseded{
      // The latest query owns the result.
    }catch(e){
      if(mounted&&e is AuthFailure&&e.code=='data_changed'){
        resetResults();
      }
      fail(e);
    }finally{
      readRequest=null;
      if(mounted){
        setState((){busy=false;reading=false;});
        if(queued&&!(searchTimer?.isActive??false))searchTimer=Timer(Duration.zero,runSearch);
      }
    }
  }
  Future<void> open(Map<String,dynamic> p)async{
    if(blocked)return;
    setState((){busy=true;error=null;});
    try{
      final result=row((await catalogCall('products/${itemId(p)}')).data['product']);
      if(itemId(result)!=itemId(p)||result['active']!=true||
          result['groupActive']==false||
          (result['hasVariants']==true&&!rows(result['variants']).any((v)=>v['active']==true))){
        throw const AuthFailure('product_unavailable',409);
      }
      if(mounted)setState(()=>detail=result);
    }catch(e){fail(e);}finally{if(mounted)setState(()=>busy=false);}
  }
  void select(Map<String,dynamic> p,Map<String,dynamic>? v){
    if(!catalogRetailOrderable(p,v))return;
    Navigator.pop(context,_LineDraft(null,itemId(p),v==null?null:itemId(v),asText(v?['sku']??p['sku']),
      v==null?asText(p['name']):'${p['name']} · ${[v['value1'],v['value2']].whereType<String>().where((x)=>x.isNotEmpty).join(' · ')}',
      asText(p['unit']),1,(v?['priceVnd']??p['priceVnd']) as int));
  }
  void selectPack(Map<String,dynamic> p,Map<String,dynamic> pack,Map<String,dynamic>? v){
    final name=[p['name'],v?['value1'],v?['value2']].whereType<String>().where((s)=>s.isNotEmpty).join(' · ');
    Navigator.pop(context,_LineDraft(null,itemId({'id':pack['productId']}),null,asText(pack['sku']),
      name,asText(pack['unit']),1,pack['priceVnd'] as int,unitsPerCarton:pack['unitsPerCarton'] as int,baseProductId:itemId(p)));
  }
  @override
  Widget build(BuildContext context){
    final p=detail;
    final variants=p==null? <Map<String,dynamic>>[]:rows(p['variants']??[]);
    final packs=p==null?<Map<String,dynamic>>[]:catalogPackRows(p);
    return AlertDialog(
      insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),
      titlePadding:const EdgeInsets.fromLTRB(16,16,16,8),
      contentPadding:const EdgeInsets.fromLTRB(12,8,12,8),
      actionsPadding:const EdgeInsets.fromLTRB(8,0,8,8),
      title:Text(p==null?'Chọn sản phẩm':asText(p['name'])),
      content:SizedBox(width:480,height:MediaQuery.sizeOf(context).height*.55,
        child:Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
          if(p==null)...[
            CatalogSearchField(controller:query,enabled:!busy||reading,
              onChanged:(_)=>schedule(),onSubmit:()=>schedule(immediate:true)),
            const SizedBox(height:6),
            CatalogCategoryChips(groups:groups,selected:groupId,onChanged:busy?null:changeGroup),
            if(groupsFailed) TextButton(onPressed:groupsLoading?null:loadGroups,
              child:const Text('Tải lại danh mục')),
          ],
          if(busy||queued)const LinearProgressIndicator(),
          if(error!=null)Text(error!),
          if(p==null&&error!=null)TextButton(onPressed:busy?null:()=>schedule(immediate:true),child:const Text('Thử lại')),
          if(p==null&&serverMode&&query.text.trim().isNotEmpty)
            Row(children:[
              const Expanded(child:Text('Tìm trên máy chủ: dùng đúng tên có dấu hoặc SKU.')),
              TextButton(onPressed:busy?null:(){
                setState((){serverMode=false;resetResults();});
                schedule(immediate:true);
              },child:const Text('Thử tìm nhanh')),
            ]),
          Expanded(child:ListView(padding:EdgeInsets.zero,children:[
            if(p==null)...[
              if(!busy&&!queued&&error==null&&products.isEmpty)
                const Padding(padding:EdgeInsets.all(16),child:Text('Không tìm thấy sản phẩm phù hợp.')),
              for(final x in products)ListTile(
                contentPadding:const EdgeInsets.symmetric(horizontal:4),
                title:Text(asText(x['name'])),
                subtitle:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
                  Text(x['legacyVariantPriceUnknown']==true?'Chọn phân loại để xem giá':
                    '${x['matchedPriceVnd'] is int ? money(x['matchedPriceVnd']) : priceRange(x)} / ${catalogSaleUnit(x)}',style:catalogPriceStyle(context)),
                  if(packPriceLabel(x).isNotEmpty)Text(packPriceLabel(x),style:catalogPriceStyle(context)),
                  if(quickSkuLabel(x).isNotEmpty)Text(quickSkuLabel(x)),
                  if(x['hasVariants']==true)const Text('Có phân loại'),
                ]),
                trailing:const Icon(Icons.chevron_right),onTap:blocked?null:()=>open(x)),
              if(next!=null)TextButton(onPressed:blocked?null:()=>load(more:true),child:const Text('Xem thêm')),
            ]else if(variants.isEmpty&&p['active']==true)...[
              if(catalogRetailOrderable(p))ListTile(title:Text(asText(p['name'])),trailing:Text(money(p['priceVnd']),style:catalogPriceStyle(context)),onTap:()=>select(p,null)),
              for(final pack in packs)ListTile(title:Text('${pack['unit']} · ${pack['sku']}'),
                subtitle:Text('1 ${pack['unit']} = ${pack['unitsPerCarton']} ${p['unit']}'),
                trailing:Text(money(pack['priceVnd']),style:catalogPriceStyle(context)),onTap:()=>selectPack(p,pack,null)),
            ]else for(final v in variants.where((x)=>x['active']==true&&p['active']==true))...[
              if(catalogRetailOrderable(p,v))ListTile(title:Text('${v['value1']} ${asText(v['value2'])}'),subtitle:Text(asText(v['sku'])),
                trailing:Text(money(v['priceVnd']??p['priceVnd']),style:catalogPriceStyle(context)),onTap:()=>select(p,v)),
              for(final pack in packs.where((x)=>x['baseVariantId']==v['id']))
                ListTile(title:Text('${pack['unit']} · ${pack['sku']}'),
                  subtitle:Text('${v['value1']} ${asText(v['value2'])}\n1 ${pack['unit']} = ${pack['unitsPerCarton']} ${p['unit']}'),
                  trailing:Text(money(pack['priceVnd']),style:catalogPriceStyle(context)),onTap:()=>selectPack(p,pack,v)),
            ],
            if(p!=null)TextButton(onPressed:busy?null:()=>setState(()=>detail=null),child:const Text('Chọn sản phẩm khác')),
          ])),
        ])),
      actions:[TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Đóng'))],
    );
  }
}

class _AuditDialog extends StatefulWidget{
  const _AuditDialog({required this.client,required this.id,required this.sessionError});
  final AdminOrderClient client;
  final String id;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_AuditDialog> createState()=>_AuditDialogState();
}
class _AuditDialogState extends State<_AuditDialog>{
  List<Map<String,dynamic>> events=[];
  int? next;
  String? error;
  bool busy=false;
  @override
  void initState(){super.initState();load();}
  Future<void> load({bool more=false})async{
    if(busy||(more&&next==null))return;
    setState((){busy=true;error=null;});
    try{
      final reply=await widget.client.call('orders/${widget.id}/audit',method:'POST',body:{'offset':more?next:0});
      final data=rows(reply.data['audit']);
      if(mounted)setState((){events=more?[...events,...data]:data;next=reply.data['nextOffset'] as int?;});
    }catch(e){if(mounted){setState(()=>error=authMessage(e));if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);}}
    finally{if(mounted)setState(()=>busy=false);}
  }
  Widget snapshotView(String label,Object? raw){
    final data=row(raw);
    return Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
      Wrap(spacing:8,runSpacing:4,crossAxisAlignment:WrapCrossAlignment.center,children:[
        Text('$label:',style:const TextStyle(fontWeight:FontWeight.bold)),
        OrderStatusBadge(data['status']),
        Text(money(data['totalVnd'])),
      ]),
      for(final i in rows(data['items']))Text('${i['sku']} · ${i['name']} — ${i['quantity']} × ${money(i['unitPriceVnd'])}'),
    ]);
  }
  @override
  Widget build(BuildContext context)=>AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),title:const Text('Lịch sử chỉnh sửa'),
    content:SizedBox(width:560,child:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.start,children:[
      if(busy)const LinearProgressIndicator(),if(error!=null)Text(error!),
      if(!busy&&error==null&&events.isEmpty)const Text('Chưa có thao tác xử lý.'),
      for(final e in events)ExpansionTile(title:Text(e['kind']=='EDIT'?'Chỉnh sửa mặt hàng':'Đổi trạng thái'),
        subtitle:Text('${orderTime(e['createdAt'])} · ${e['actor']}\n${e['reason']}'),children:[
          snapshotView('Trước',e['before']),const Divider(),snapshotView('Sau',e['after']),
        ]),
      if(next!=null)TextButton(onPressed:busy?null:()=>load(more:true),child:const Text('Xem thêm')),
    ]))),
    actions:[TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Đóng'))],
  );
}
