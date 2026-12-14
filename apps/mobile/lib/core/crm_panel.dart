import 'package:flutter/material.dart';
import 'admin_order_panel.dart';
import 'auth_api.dart';
import 'manual_customer.dart';
import 'retained_tabs.dart';
import 'customer_actions.dart';
import 'compact_ui.dart';
import 'sales_filters.dart';
import 'staff_panel.dart';
import 'catalog_panel.dart' show row, rows, itemId, asText;
import 'ordering_panel.dart' show orderTime, OrderStatusBadge, OrderCodeLabel;

String crmMoney(Object? value) {
  // Totals may exceed JavaScript's safe integer range. Never round money.
  if (value is! String || !RegExp(r'^[0-9]+$').hasMatch(value)) return '—';
  final parts = <String>[];
  for (var end = value.length; end > 0; end -= 3) {
    parts.insert(0, value.substring(end < 3 ? 0 : end - 3, end));
  }
  return '${parts.join('.')}đ';
}
DateTime vietnamToday() {
  final now = DateTime.now().toUtc().add(const Duration(hours: 7));
  return DateTime(now.year, now.month, now.day);
}
String crmDate(DateTime date) {
  String two(int n) => n.toString().padLeft(2, '0');
  return '${date.year.toString().padLeft(4, '0')}-${two(date.month)}-${two(date.day)}';
}
String _last(Object? value) => value == null ? 'Chưa mua' : orderTime(value);
String _customerName(Map<String,dynamic> c) {
  final store = asText(c['storeName']);
  return store.isEmpty ? asText(c['name']) : '$store · ${asText(c['name'])}';
}
Widget _error(String? error) => error == null ? const SizedBox.shrink() :
  Padding(padding: const EdgeInsets.symmetric(vertical: 8), child: Text(error));
void _session(Object error, ValueChanged<AuthFailure> handler) {
  if (error is AuthFailure && error.invalidSession) handler(error);
}

const _customerFilters=<String,String>{
  'ALL':'Tất cả','STALE':'Lâu chưa mua (>30 ngày)','NEVER':'Chưa từng mua',
  'PENDING_PRICE':'Chờ duyệt xem giá','APPROVED_PRICE':'Đã duyệt xem giá',
};

class AdminCrmPanel extends StatefulWidget {
  const AdminCrmPanel({super.key,required this.client,required this.sessionError,required this.openOrder});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  final ValueChanged<String> openOrder;
  @override
  State<AdminCrmPanel> createState()=>_AdminCrmPanelState();
}
class _AdminCrmPanelState extends State<AdminCrmPanel> with RetainedReads<AdminCrmPanel> {
  @override
  AuthApi get retainedApi => widget.client.api;
  @override
  Set<ReadDomain> get retainedDomains => {ReadDomain.crm};
  @override
  Duration get retainedTtl => const Duration(minutes: 2);
  @override
  bool get retainedBusy => busy;
  @override
  Future<void> reloadRetained() => load(retain:true);

  final query=TextEditingController();
  String filter='ALL',appliedQuery='',staffFilter=allStaff;
  List<Map<String,dynamic>> customers=[];
  int? next;
  int pages=1;
  bool busy=false;
  String? error;
  Future<void>? _activeLoad;
  @override
  void initState(){super.initState();load();}
  @override
  void dispose(){query.dispose();super.dispose();}
  Future<void> refresh()async{refreshReads(retainedApi,retainedDomains);await load(retain:true);}
  Future<void> load({bool more=false,bool retain=false})async{
    if(_activeLoad!=null||busy||(more&&next==null)||!mounted)return;
    final operation=_load(more:more,retain:retain);
    _activeLoad=operation;
    try{await operation;}finally{_activeLoad=null;}
  }
  Future<void> _load({required bool more,required bool retain})async{
    final search=more||retain?appliedQuery:query.text.trim();
    retainedReadStarted();
    setState((){busy=true;error=null;});
    try{
      final result=await retainedPages((offset)=>widget.client.call('customers/search',method:'POST',body:{
        'query':search,'filter':filter,'offset':offset,...staffFilterBody(staffFilter)}),'customers',retain?pages:1,start:more?next!:0);
      final list=rows(result.data['customers']);
      final nextOffset=result.data['nextOffset'] as int?;
      retainedReadCheck();
      if(mounted){
        setState((){
          appliedQuery=search;customers=more?[...customers,...list]:list;next=nextOffset;
          if(more){pages++;}else{if(!retain)pages=1;retainedReadSucceeded();}
        });
      }
    }catch(e){
      if(mounted){setState(()=>error=authMessage(e));_session(e,widget.sessionError);}
    }finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
  }
  Future<void> open(Map<String,dynamic> c)async{
    final orderId=await Navigator.of(context).push<String>(MaterialPageRoute(builder:(_)=>_CustomerPage(
      id:itemId(c),client:widget.client,sessionError:widget.sessionError)));
    if(!mounted)return;
    if(orderId!=null){widget.openOrder(orderId);}
    else {await load(retain:true);}
  }
  String _staffLabel(String value)=>value==allStaff?'Tất cả nhân viên':
    value==unassignedStaff?'Chưa phân công':'Đã lọc theo nhân viên';

  Future<void> _applyFilters(String status,String staff)async{
    while(mounted&&_activeLoad!=null){await _activeLoad;}
    if(!mounted)return;
    if(widget.client.staff)staff=allStaff;
    if(status==filter&&staff==staffFilter)return;
    setState((){filter=status;staffFilter=staff;customers=[];next=null;pages=1;});
    await load();
  }

  Future<void> _pickFilters()async{
    var status=filter,staff=staffFilter;
    final picked=await showModalBottomSheet<({String status,String staff})>(
      context:context,isScrollControlled:true,useSafeArea:true,
      constraints:const BoxConstraints(maxWidth:640),
      builder:(ctx)=>StatefulBuilder(builder:(ctx,update)=>CompactFilterSheet(
        title:'Lọc khách hàng',
        child:Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
          DropdownButtonFormField<String>(key:ValueKey(status),initialValue:status,isExpanded:true,
            decoration:const InputDecoration(labelText:'Trạng thái khách hàng'),
            items:[for(final entry in _customerFilters.entries)DropdownMenuItem(
              value:entry.key,child:Text(entry.value,maxLines:1,overflow:TextOverflow.ellipsis))],
            onChanged:(v){if(v!=null)update(()=>status=v);}),
          if(!widget.client.staff)...[
            const SizedBox(height:12),
            Text('Nhân viên phụ trách',style:Theme.of(ctx).textTheme.labelMedium),
            OutlinedButton.icon(onPressed:()async{
              final next=await pickStaffFilter(ctx,widget.client,widget.sessionError,staff);
              if(ctx.mounted&&next!=null)update(()=>staff=next);
            },icon:const Icon(Icons.groups_outlined),label:Text(_staffLabel(staff))),
          ],
        ]),
        onReset:()=>update((){status='ALL';staff=allStaff;}),
        onApply:()=>Navigator.pop(ctx,(status:status,staff:staff)),
      )));
    if(mounted&&picked!=null)await _applyFilters(picked.status,picked.staff);
  }

  Future<void> addCustomer()async{
    final result=await editManualCustomer(context,widget.client,widget.sessionError);
    if(mounted&&result!=null)await load(retain:true);
  }
  @override
  Widget build(BuildContext context)=>Column(children:[
    Padding(padding:const EdgeInsets.fromLTRB(12,8,12,4),child:Column(children:[
      CompactAdminToolbar(search:TextField(controller:query,enabled:!busy,maxLength:100,
        textInputAction:TextInputAction.search,onSubmitted:(_)=>load(),
        decoration:InputDecoration(labelText:'Tìm khách',counterText:'',isDense:true,
          contentPadding:const EdgeInsets.symmetric(horizontal:10,vertical:14),
          suffixIcon:IconButton(tooltip:'Tìm khách hàng',onPressed:busy?null:()=>load(),icon:const Icon(Icons.search)))),
        actions:[
          CompactAdminAction(label:'Lọc khách hàng',icon:Icons.tune,
            active:filter!='ALL'||staffFilter!=allStaff,onPressed:busy?null:_pickFilters),
          if(!widget.client.staff)CompactAdminAction(label:'Thêm khách hàng',icon:Icons.person_add_alt_1,
            primary:true,onPressed:busy?null:addCustomer),
        ]),
      if(filter!='ALL'||staffFilter!=allStaff)CompactFilterSummary(
        label:[if(filter!='ALL')_customerFilters[filter]!,if(staffFilter!=allStaff)_staffLabel(staffFilter)].join(' · '),
        onClear:busy?null:()=>_applyFilters('ALL',allStaff)),
    ])),
    Expanded(child:RefreshIndicator(onRefresh:refresh,child:ListView(
    padding:const EdgeInsets.fromLTRB(12,4,12,12),physics:const AlwaysScrollableScrollPhysics(),children:[
      if(busy)const LinearProgressIndicator(),
      _error(error),
      if(!busy&&error==null&&customers.isEmpty)const Padding(padding:EdgeInsets.all(16),child:Text('Không có khách hàng.')),
      for(final c in customers)Card(
        key:ValueKey('customer-card:${itemId(c)}'),
        child:Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
          ListTile(
            dense:true,visualDensity:VisualDensity.compact,
            contentPadding:const EdgeInsets.symmetric(horizontal:12),
            leading:Tooltip(message:c['canViewPrice']==true?'Đã duyệt xem giá':'Chờ duyệt xem giá',
              child:Icon(Icons.circle,size:12,color:c['canViewPrice']==true?Colors.green:Colors.amber,
                key:ValueKey('price-status:${itemId(c)}'))),
            title:Text(_customerName(c),maxLines:1,overflow:TextOverflow.ellipsis,
              style:Theme.of(context).textTheme.titleSmall),
            subtitle:Text('${asText(c['phone']).trim().isEmpty?'Chưa có SĐT':asText(c['phone'])} · ${customerAccountLabel(c)}',
              maxLines:1,overflow:TextOverflow.ellipsis,
              style:Theme.of(context).textTheme.bodySmall),
            trailing:const Icon(Icons.chevron_right),onTap:busy?null:()=>open(c)),
          Padding(padding:const EdgeInsets.symmetric(horizontal:12),child:Row(children:[
            Expanded(child:Text('Tháng: ${crmMoney(c['monthVnd'])}',
              maxLines:1,overflow:TextOverflow.ellipsis,
              style:Theme.of(context).textTheme.bodySmall)),
            const SizedBox(width:8),
            // Reserve one action row regardless of the available contact methods.
            ConstrainedBox(constraints:const BoxConstraints(minHeight:48),
              child:CustomerContactActions(customer:c)),
          ])),
        ])),
      if(next!=null)TextButton(onPressed:busy?null:()=>load(more:true),child:const Text('Xem thêm')),
      TextButton.icon(onPressed:busy?null:refresh,icon:const Icon(Icons.refresh),label:const Text('Tải lại')),
    ],
  ))) ]);
}

class _CustomerPage extends StatefulWidget{
  const _CustomerPage({required this.id,required this.client,required this.sessionError});
  final String id;
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_CustomerPage> createState()=>_CustomerPageState();
}
class _CustomerPageState extends State<_CustomerPage> with RetainedReads<_CustomerPage>{
  @override
  AuthApi get retainedApi => widget.client.api;
  @override
  Set<ReadDomain> get retainedDomains => {ReadDomain.crm};
  @override
  Duration get retainedTtl => const Duration(minutes: 2);
  @override
  bool get retainedBusy => busy;
  @override
  Future<void> reloadRetained() => load();

  Map<String,dynamic>? customer;
  bool busy=false;
  String? error;
  @override
  void initState(){super.initState();load();}
  Future<void> refresh()async{refreshReads(retainedApi,retainedDomains);await load();}
  Future<void> load()async{
    if(busy)return;
    retainedReadStarted();
    setState((){busy=true;error=null;});
    try{
      final c=row((await widget.client.call('customers/${widget.id}')).data['customer']);
      retainedReadCheck();
      if(mounted)setState((){customer=c;retainedReadSucceeded();});
    }catch(e){
      if(mounted){setState(()=>error=authMessage(e));_session(e,widget.sessionError);}
    }finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
  }
  Future<void> setPriceAccess(bool approved)async{
    final before=customer;
    if(busy||before==null||before['priceAccessRevision'] is! int)return;
    setState((){busy=true;error=null;});
    try{
      final reply=await widget.client.call('customers/${widget.id}/price-access',method:'POST',
        body:{'approved':approved,'revision':before['priceAccessRevision']});
      final next=row(reply.data['customer']);
      if(itemId(next)!=widget.id||priceAccessFrom(next)?.$1!=approved){
        throw const AuthFailure('invalid_response');
      }
      if(mounted)setState(()=>customer=next);
    }catch(e){
      if(mounted){setState(()=>error=authMessage(e));_session(e,widget.sessionError);}
    }finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
  }
  @override
  Widget build(BuildContext context){
    final c=customer;
    return Scaffold(
      appBar:AppBar(title:Text(c==null?'Hồ sơ khách hàng':_customerName(c)),
        actions:[IconButton(tooltip:'Tải lại hồ sơ',onPressed:busy?null:refresh,icon:const Icon(Icons.refresh))]),
      body:c==null?Column(children:[if(busy)const LinearProgressIndicator(),_error(error),
        if(!busy)TextButton(onPressed:refresh,child:const Text('Thử lại'))]):
      RetainedTabs(labels:const ['Hồ sơ','Đơn hàng','SKU đã mua'],pages:[
        ListView(padding:const EdgeInsets.all(12),children:[
          Text(_customerName(c),style:Theme.of(context).textTheme.titleLarge),
          if(c['code']!=null)Text('Mã KH: ${asText(c['code'])}'),
          Text('Điện thoại: ${asText(c['phone'])}'),
          if(contactNumber(c['zalo'])!=null)Text('Zalo: ${asText(c['zalo'])}'),
          CustomerContactActions(customer:c),
          Text('Email: ${asText(c['email'])}'),
          Text('Tài khoản: ${customerAccountLabel(c)}'),
          if(c['activationEmail']!=null)Text('Email chờ xác minh: ${asText(c['activationEmail'])}'),
          if(!widget.client.staff&&manualCustomer(c))Wrap(spacing:8,children:[
            OutlinedButton.icon(onPressed:busy?null:()async{
              final changed=await editManualCustomer(context,widget.client,widget.sessionError,initial:c);
              if(mounted&&changed!=null)await load();
            },icon:const Icon(Icons.edit),label:const Text('Sửa hồ sơ')),
            FilledButton.icon(onPressed:busy?null:()async{
              final changed=await activateManualCustomer(context,widget.client,widget.sessionError,c);
              if(mounted&&changed==true)await load();
            },icon:const Icon(Icons.person_add),label:Text(c['accountState']=='PENDING'?'Quản lý kích hoạt':'Tạo tài khoản')),
          ]),
          if(asText(c['notes']).isNotEmpty)Text('Ghi chú: ${asText(c['notes'])}'),
          const Divider(),
          Text('Mua gần nhất: ${_last(c['lastPurchaseAt'])}'),
          Text('Đơn hoàn thành: ${asText(c['completedOrders'])}'),
          Text('Doanh số tháng: ${crmMoney(c['monthVnd'])}'),
          Text('Doanh số tích lũy: ${crmMoney(c['lifetimeVnd'])}'),
          const Divider(),
          Text('Địa chỉ giao hàng',style:Theme.of(context).textTheme.titleMedium),
          if(rows(c['addresses']).isEmpty)const Text('Chưa có địa chỉ.'),
          for(final a in rows(c['addresses']))Card(child:ListTile(
            title:Text('${asText(a['label'])}${a['isDefault']==true?' (mặc định)':''}'),
            subtitle:Text('${asText(a['recipient'])} · ${asText(a['phone'])}\n${asText(a['address'])}'))),
          const Divider(),
          Text('Thông tin xuất hóa đơn',style:Theme.of(context).textTheme.titleMedium),
          if(c['invoice']==null)const Text('Chưa có thông tin.'),
          if(c['invoice']!=null)...[
            Text('Tên đơn vị: ${asText(row(c['invoice'])['legalName'])}'),
            Text('Mã số thuế: ${asText(row(c['invoice'])['taxCode'])}'),
            Text('Địa chỉ: ${asText(row(c['invoice'])['billingAddress'])}'),
            Text('Email hóa đơn: ${asText(row(c['invoice'])['invoiceEmail'])}'),
          ],
          const Divider(),
          if(busy)const LinearProgressIndicator(),
          _error(error),
          SwitchListTile(contentPadding:EdgeInsets.zero,title:const Text('Cho phép xem giá'),
            subtitle:Text(c['canViewPrice']==true?'Đã duyệt xem giá và đặt hàng':'Chờ duyệt · chỉ xem sản phẩm'),
            value:c['canViewPrice']==true,
            onChanged:widget.client.staff||busy||c['priceAccessRevision'] is! int?null:setPriceAccess),
        ]),
        _CustomerHistory(id:widget.id,kind:'orders',client:widget.client,sessionError:widget.sessionError),
        _CustomerHistory(id:widget.id,kind:'skus',client:widget.client,sessionError:widget.sessionError),
      ]),
    );
  }
}
class _CustomerHistory extends StatefulWidget{
  const _CustomerHistory({required this.id,required this.kind,required this.client,required this.sessionError});
  final String id,kind;
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_CustomerHistory> createState()=>_CustomerHistoryState();
}
class _CustomerHistoryState extends State<_CustomerHistory> with RetainedReads<_CustomerHistory>{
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

  List<Map<String,dynamic>> entries=[];
  int? next;
  int pages=1;
  bool busy=false;
  String? error;
  @override
  void initState(){super.initState();load();}
  Future<void> refresh()async{refreshReads(retainedApi,retainedDomains);await load(retain:true);}
  Future<void> load({bool more=false,bool retain=false})async{
    if(busy||(more&&next==null))return;
    retainedReadStarted();
    setState((){busy=true;error=null;});
    try{
      final result=await retainedPages((offset)=>widget.client.call('customers/${widget.id}/${widget.kind}',method:'POST',body:{'offset':offset}),widget.kind,retain?pages:1,start:more?next!:0);
      final list=rows(result.data[widget.kind]);
      final nextOffset=result.data['nextOffset'] as int?;
      retainedReadCheck();
      if(mounted){setState((){entries=more?[...entries,...list]:list;next=nextOffset;
        if(more){pages++;}else{if(!retain)pages=1;retainedReadSucceeded();}});}
    }catch(e){
      if(mounted){setState(()=>error=authMessage(e));_session(e,widget.sessionError);}
    }finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
  }
  @override
  Widget build(BuildContext context)=>RefreshIndicator(onRefresh:refresh,child:ListView(
    padding:const EdgeInsets.all(12),physics:const AlwaysScrollableScrollPhysics(),children:[
      Text(widget.kind=='orders'?'Lịch sử tất cả trạng thái đơn':'SKU đã mua — chỉ đơn hoàn thành',
        style:Theme.of(context).textTheme.titleMedium),
      if(busy)const LinearProgressIndicator(),
      _error(error),
      if(!busy&&error==null&&entries.isEmpty)const Text('Chưa có dữ liệu.'),
      for(final e in entries)
        if(widget.kind=='orders')Card(child:ListTile(
          title:OrderCodeLabel(e['code']),
           subtitle:Column(crossAxisAlignment:CrossAxisAlignment.start,mainAxisSize:MainAxisSize.min,children:[
             OrderStatusBadge(e['status']),
             Text('${crmMoney(e['totalVnd'])} · Đặt: ${orderTime(e['createdAt'])}'
               '${e['completedAt']!=null?'\nHoàn thành: ${orderTime(e['completedAt'])}':''}'),
           ]),
           trailing:const Icon(Icons.chevron_right),
          onTap:()=>Navigator.of(context).pop(itemId(e))))
        else Card(child:ListTile(
          title:Text('${asText(e['sku'])} · ${asText(e['name'])}'),
          subtitle:Text('Đã mua: ${asText(e['quantity'])} ${asText(e['unit'])}\n${crmMoney(e['totalVnd'])}'))),
      if(next!=null)TextButton(onPressed:busy?null:()=>load(more:true),child:const Text('Xem thêm')),
      TextButton.icon(onPressed:busy?null:refresh,icon:const Icon(Icons.refresh),label:const Text('Tải lại')),
    ],
  ));
}

const _periods={'DAY':'Ngày','WEEK':'Tuần','MONTH':'Tháng','QUARTER':'Quý','YEAR':'Năm','RANGE':'Khoảng ngày'};
const _dimensions={'TIME':'Thời gian','CUSTOMER':'Khách hàng','PRODUCT':'Sản phẩm','SKU':'SKU / phân loại','GROUP':'Danh mục','LINE':'Nhóm lớn Tập Vở / VPP'};

class SalesOverviewCard extends StatefulWidget {
  const SalesOverviewCard({super.key,required this.client,required this.sessionError});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<SalesOverviewCard> createState()=>_SalesOverviewCardState();
}
class _SalesOverviewCardState extends State<SalesOverviewCard> with RetainedReads<SalesOverviewCard>{
  @override
  AuthApi get retainedApi => widget.client.api;
  @override
  Set<ReadDomain> get retainedDomains => {ReadDomain.reports};
  @override
  Duration get retainedTtl => const Duration(minutes: 2);
  @override
  bool get retainedBusy => busy;
  @override
  Future<void> reloadRetained() => load();

  Map<String,dynamic>? report;
  bool busy=false;
  String? error;
  @override
  void initState(){super.initState();load();}
  Future<void> refresh()async{refreshReads(retainedApi,retainedDomains);await load();}
  Future<void> load()async{
    if(busy)return;
    retainedReadStarted();
    setState((){busy=true;error=null;});
    try{
      final result=await widget.client.call('reports/sales',method:'POST',body:{
        'period':'MONTH','date':crmDate(vietnamToday()),'dimension':'TIME','offset':0});
      if(result.data['totalVnd'] is! String||result.data['reconciled'] is! bool)throw const AuthFailure('invalid_response');
      retainedReadCheck();
      if(mounted)setState((){report=result.data;retainedReadSucceeded();});
    }catch(e){
      if(mounted){setState(()=>error=authMessage(e));_session(e,widget.sessionError);}
    }finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
  }
  Future<void> open()async{
    await Navigator.of(context).push<void>(MaterialPageRoute(builder:(_)=>AdminSalesPage(
      client:widget.client,sessionError:widget.sessionError)));
    if(mounted)await load();
  }
  @override
  Widget build(BuildContext context)=>Card(child:Padding(padding:const EdgeInsets.all(12),child:Column(
    crossAxisAlignment:CrossAxisAlignment.start,children:[
      Row(children:[const Expanded(child:Text('Doanh số tháng này',style:TextStyle(fontWeight:FontWeight.bold))),
        IconButton(tooltip:'Tải lại doanh số',onPressed:busy?null:refresh,icon:const Icon(Icons.refresh))]),
      if(busy)const LinearProgressIndicator(),
      _error(error),
      if(report!=null)...[
        Text(crmMoney(report!['totalVnd']),style:Theme.of(context).textTheme.headlineSmall),
        Text('${asText(report!['completedOrders'])} đơn hoàn thành'),
        if(report!['reconciled']!=true)const Text('Cảnh báo: số liệu chưa khớp.'),
      ],
      TextButton.icon(onPressed:open,icon:const Icon(Icons.bar_chart),label:const Text('Báo cáo doanh số')),
    ],
  )));
}

class AdminSalesPage extends StatefulWidget{
  const AdminSalesPage({super.key,required this.client,required this.sessionError,this.embedded=false});
  final bool embedded;
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<AdminSalesPage> createState()=>_AdminSalesPageState();
}
class _AdminSalesPageState extends State<AdminSalesPage> with RetainedReads<AdminSalesPage>{
  @override
  AuthApi get retainedApi => widget.client.api;
  @override
  Set<ReadDomain> get retainedDomains => {ReadDomain.reports};
  @override
  Duration get retainedTtl => const Duration(minutes: 2);
  @override
  bool get retainedBusy => busy;
  @override
  Future<void> reloadRetained() => load(pageOffset:offset);

  String period='MONTH',dimension='TIME',staffFilter=allStaff;
  DateTime date=vietnamToday(),toDate=vietnamToday();
  SalesFilters filters=const SalesFilters();
  int offset=0;
  bool busy=false;
  String? error;
  Map<String,dynamic>? report;
  List<Map<String,dynamic>> entries=[];
  Future<void>? _activeLoad;
  @override
  void initState(){super.initState();load();}

  Future<void> refresh() async {
    // Pull-to-refresh can happen during pagination or an automatic reload.
    // Wait for that read, then invalidate and reload the current page.
    final active = _activeLoad;
    if (active != null) await active;
    if (!mounted) return;
    await load(pageOffset: offset, force: true);
  }

  Future<void> load({int pageOffset=0, bool force=false}) async {
    final active = _activeLoad;
    if (active != null) {
      await active;
      return;
    }
    if (!mounted) return;
    if (force) refreshReads(retainedApi, retainedDomains);
    final operation = _load(pageOffset: pageOffset);
    _activeLoad = operation;
    try {
      await operation;
    } finally {
      _activeLoad = null;
    }
  }

  Future<void> _load({required int pageOffset})async{
    retainedReadStarted();
    setState((){busy=true;error=null;offset=pageOffset;});
    try{
      final result=await widget.client.call('reports/sales',method:'POST',body:{
        'period':period,'date':crmDate(date),'dimension':dimension,'offset':pageOffset,
        if(period=='RANGE')'toDate':crmDate(toDate),...filters.data,...staffFilterBody(staffFilter)});
      final list=rows(result.data['rows']);
      if(result.data['totalVnd'] is! String||result.data['reconciled'] is! bool)throw const AuthFailure('invalid_response');
      retainedReadCheck();
      if(mounted)setState((){report=result.data;entries=list;retainedReadSucceeded();});
    }catch(e){
      if(mounted){setState(()=>error=authMessage(e));_session(e,widget.sessionError);}
    }finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
  }
  Future<void> pickRange()async{
    final chosen=await showDateRangePicker(context:context,initialDateRange:DateTimeRange(start:date,end:toDate.isBefore(date)?date:toDate),
      firstDate:DateTime(2000),lastDate:DateTime(2099,12,31),helpText:'Chọn từ ngày đến ngày',
      cancelText:'Hủy',confirmText:'Áp dụng',saveText:'Áp dụng');
    if(!mounted||chosen==null)return;
    // UTC arithmetic avoids local daylight-saving offsets.
    final days=DateTime.utc(chosen.end.year,chosen.end.month,chosen.end.day)
      .difference(DateTime.utc(chosen.start.year,chosen.start.month,chosen.start.day)).inDays+1;
    if(days>366){setState(()=>error='Chọn khoảng ngày tối đa 366 ngày.');return;}
    setState((){date=chosen.start;toDate=chosen.end;period='RANGE';});
    await load();
  }
  Future<void> selectStaff()async{
    final picked=await pickStaffFilter(context,widget.client,widget.sessionError,staffFilter,historicalSales:true);
    if(!mounted||picked==null)return;
    while(mounted&&_activeLoad!=null){await _activeLoad;}
    if(!mounted)return;
    setState((){staffFilter=picked;report=null;entries=[];});await load();
  }
  Future<void> pickFilters()async{
    final selected=await showSalesFilters(context,widget.client,widget.sessionError,filters);
    if(!mounted||selected==null)return;
    setState(()=>filters=selected);
    await load();
  }
  Future<void> pickDate()async{
    final chosen=await showDatePicker(context:context,initialDate:date,firstDate:DateTime(2000),lastDate:DateTime(2099,12,31),
      helpText:'Chọn ngày thuộc kỳ báo cáo',cancelText:'Hủy',confirmText:'Chọn');
    if(chosen!=null&&mounted){setState(()=>date=chosen);await load();}
  }
  @override
  Widget build(BuildContext context){
    final r=report;
    final body=RefreshIndicator(onRefresh:refresh,child:ListView(
      padding:const EdgeInsets.all(12),physics:const AlwaysScrollableScrollPhysics(),children:[
        CompactPair(
          first:DropdownButtonFormField<String>(key:ValueKey(period),initialValue:period,isExpanded:true,
            decoration:const InputDecoration(labelText:'Kỳ báo cáo'),
            items:[for(final e in _periods.entries)DropdownMenuItem(value:e.key,child:Text(e.value,maxLines:1,overflow:TextOverflow.ellipsis))],
            onChanged:busy?null:(v){if(v!=null){
              setState((){period=v;if(v=='RANGE'&&toDate.isBefore(date))toDate=date;});
              load();
            }}),
          second:OutlinedButton(onPressed:busy?null:period=='RANGE'?pickRange:pickDate,
            child:Text(period=='RANGE'?'${crmDate(date)}\n${crmDate(toDate)}':crmDate(date),
              textAlign:TextAlign.center))),
        const SizedBox(height:12),
        CompactPair(
          first:DropdownButtonFormField<String>(key:ValueKey(dimension),initialValue:dimension,isExpanded:true,
            decoration:const InputDecoration(labelText:'Phân tích theo'),
            items:[for(final e in _dimensions.entries)if(!widget.client.staff||e.key!='CUSTOMER')DropdownMenuItem(value:e.key,child:Text(e.value,maxLines:1,overflow:TextOverflow.ellipsis))],
            onChanged:busy?null:(v){if(v!=null){setState(()=>dimension=v);load();}}),
          second:OutlinedButton(onPressed:busy?null:pickFilters,
            child:Text(filters.label,textAlign:TextAlign.center,maxLines:2,overflow:TextOverflow.ellipsis))),
        const SizedBox(height:12),
        if(!widget.client.staff) OutlinedButton.icon(onPressed:busy?null:selectStaff,icon:const Icon(Icons.groups_outlined),
          label:Text(staffFilter==allStaff?'Nhân viên: Tất cả':staffFilter==unassignedStaff?'Chưa phân công':'Đã lọc theo nhân viên')),
        if(busy)const LinearProgressIndicator(),
        _error(error),
        if(r!=null)...[
          Card(child:Padding(padding:const EdgeInsets.all(12),child:Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
            Text('Doanh số đơn hoàn thành',style:Theme.of(context).textTheme.labelMedium),
            Text(crmMoney(r['totalVnd']),style:Theme.of(context).textTheme.headlineSmall),
            Text('${asText(r['completedOrders'])} đơn hoàn thành${r['quantity']!=null?' · SL ${asText(r['quantity'])}':''}'),
            if(r['filtered']==true)const Text('Chỉ mặt hàng đã lọc.'),
            if(r['reconciled']!=true)Text('CẢNH BÁO: Số liệu chưa khớp',
              style:TextStyle(fontWeight:FontWeight.bold,color:Theme.of(context).colorScheme.error)),
            ExpansionTile(tilePadding:EdgeInsets.zero,childrenPadding:EdgeInsets.zero,
              title:const Text('Đối soát'),children:[
                Text('Từ ${orderTime(r['from'])} đến trước ${orderTime(r['to'])}'),
                Text('Tổng mặt hàng: ${crmMoney(r['lineTotalVnd'])}'),
                Text('Tổng theo nhóm: ${crmMoney(r['groupedTotalVnd'])}'),
                Text(r['reconciled']==true?'Khớp':'Chưa khớp'),
                const Text('Theo ngày hoàn thành, không phải tiền đã thu.'),
              ]),
          ]))),
          if(entries.isEmpty)const Padding(padding:EdgeInsets.all(12),child:Text('Không có doanh số trong kỳ.'))
          else ...[
            Padding(padding:const EdgeInsets.symmetric(horizontal:8,vertical:6),child:Row(children:[
              Expanded(child:Text(_dimensions[asText(r['dimension'])]??_dimensions[dimension]!,
                style:Theme.of(context).textTheme.labelMedium)),
              Text('Doanh số',style:Theme.of(context).textTheme.labelMedium),
            ])),
            const Divider(height:1),
            for(final e in entries)...[
              Padding(key:ValueKey('sales-row:${asText(e['id'])}'),
                padding:const EdgeInsets.symmetric(horizontal:8,vertical:10),child:Row(
                crossAxisAlignment:CrossAxisAlignment.start,children:[
                  Expanded(flex:3,child:Text(asText(e['label']))),
                  const SizedBox(width:8),
                  Expanded(flex:2,child:Column(crossAxisAlignment:CrossAxisAlignment.end,children:[
                    Text(crmMoney(e['totalVnd']),textAlign:TextAlign.end,style:const TextStyle(fontWeight:FontWeight.w600)),
                    if(e['orders']!=null||e['quantity']!=null)Text(
                      [if(e['orders']!=null)'${asText(e['orders'])} đơn',if(e['quantity']!=null)'SL ${asText(e['quantity'])}'].join(' · '),
                      textAlign:TextAlign.end,style:Theme.of(context).textTheme.bodySmall),
                  ])),
                ])),
              const Divider(height:1),
            ],
          ],
          if(offset>0||r['nextOffset'] is int)Row(mainAxisAlignment:MainAxisAlignment.spaceBetween,children:[
            TextButton(onPressed:busy||offset==0?null:()=>load(pageOffset:offset-20),child:const Text('Trang trước')),
            TextButton(onPressed:busy||r['nextOffset'] is! int?null:()=>load(pageOffset:r['nextOffset'] as int),child:const Text('Trang sau')),
          ]),
        ],
        TextButton.icon(onPressed:busy?null:refresh,icon:const Icon(Icons.refresh),label:const Text('Tải lại báo cáo')),
      ],
    ));
    return widget.embedded?body:Scaffold(appBar:AppBar(title:const Text('Báo cáo doanh số')),body:body);
  }
}

class AdminOrdersTabs extends StatelessWidget{
  const AdminOrdersTabs({super.key,required this.client,required this.sessionError,this.initialOrderId,this.orderSerial=0});
  final int orderSerial;
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  final String? initialOrderId;
  @override
  Widget build(BuildContext context)=>RetainedTabs(labels:const ['Đơn','Doanh số'],selectFirstSerial:orderSerial,pages:[
    AdminOrdersPanel(client:client,sessionError:sessionError,initialOrderId:initialOrderId,orderSerial:orderSerial),
    AdminSalesPage(client:client,sessionError:sessionError,embedded:true),
  ]);
}
