import 'package:flutter/material.dart';
import 'platform/native_channel.dart';
import 'platform/web_capabilities.dart';
import 'auth_api.dart';
import 'retained_tabs.dart';
import 'ui_feedback.dart';
import 'compact_ui.dart';
import 'catalog_panel.dart' show row, rows, itemId, asText;

class AccountPanel extends StatefulWidget {
  const AccountPanel({super.key, required this.account, required this.token,
    required this.api, required this.logout, required this.sessionError, this.checkUpdate,
    this.nppName,this.changeNpp});
  final AuthAccount account;
  final String token;
  final AuthApi api;
  final VoidCallback logout;
  final VoidCallback? checkUpdate,changeNpp;
  final String? nppName;
  final ValueChanged<AuthFailure> sessionError;

  @override
  State<AccountPanel> createState() => _AccountPanelState();
}

typedef _Field = (String key, String title, int max, TextInputType? keyboard);
const _profileFields = <_Field>[
  ('name','Tên khách hàng',120,null),('storeName','Tên cửa hàng',120,null),
  ('phone','Số điện thoại',32,TextInputType.phone),
  ('zalo','Zalo (tùy chọn)',32,TextInputType.phone),
];
const _invoiceFields = <_Field>[
  ('legalName','Tên đơn vị / người mua',200,null),('taxCode','Mã số thuế',32,null),
  ('billingAddress','Địa chỉ xuất hóa đơn',500,null),('invoiceEmail','Email nhận hóa đơn',254,TextInputType.emailAddress),
];
const _addressFields = <_Field>[
  ('label','Tên địa chỉ',80,null),('recipient','Người nhận',120,null),
  ('phone','Điện thoại',32,TextInputType.phone),('address','Địa chỉ đầy đủ',500,null),
];

class _AccountPanelState extends State<AccountPanel> with RetainedReads<AccountPanel> {
  @override
  AuthApi get retainedApi => widget.api;
  @override
  Set<ReadDomain> get retainedDomains => {ReadDomain.profile};
  @override
  Duration get retainedTtl => const Duration(minutes: 5);
  @override
  bool get retainedBusy => busy;
  @override
  Future<void> reloadRetained() => load();

  Map<String,dynamic>? profile,invoice;
  Map<String,Map<String,dynamic>> locations = {};
  List<Map<String,dynamic>> addresses = [];
  bool busy = false;
  String? message;
  @override
  void initState() { super.initState(); load(); }

  Future<AuthReply> call(String path,{String method='GET',Map<String,Object?>? body}) =>
    widget.api.call('/api/v1/me/$path',method:method,body:body,token:widget.token);
  void fail(Object e) {
    if (!mounted) return;
    setState(() => message=authMessage(e));
    if(e is AuthFailure && e.invalidSession) widget.sessionError(e);
  }
  Future<void> refresh()async{refreshReads(retainedApi,retainedDomains);await load();}
  Future<void> load() async {
    if(busy) return;
    retainedReadStarted();
    setState(() {busy=true;message=null;});
    try {
      final p=row((await call('profile')).data['profile']);
      final a=rows((await call('addresses')).data['addresses']);
      final raw=(await call('invoice')).data['invoice'];
      final bill=raw==null?null:row(raw);
      final pins=rows((await call('address-locations')).data['locations']);
      if(p['name'] is! String || a.any((v)=>['label','recipient','phone','address'].any((k)=>v[k] is! String)) ||
          pins.any((v)=>v['addressId'] is! String || v['latitude'] is! num || v['longitude'] is! num)) {
        throw const AuthFailure('invalid_response');
      }
      for(final item in a) { itemId(item); }
      retainedReadCheck();
      if (mounted) {
        setState(() {
          profile=p;addresses=a;invoice=bill;
          locations={for(final pin in pins) pin['addressId'] as String:pin};
          retainedReadSucceeded();
        });
      }
    } catch(e) { fail(e); }
    finally { if(mounted) {setState(()=>busy=false);retainedFinished();} }
  }
  Future<void> edit(String title,List<_Field> fields,Map<String,dynamic>? data,
      String path,String method,{Set<String> requiredFields=const {},bool gps=false}) async {
    if(busy) return;
    final id=data?['id'];
    final changed=await showDialog<bool>(context:context,barrierDismissible:false,builder:(_)=>_AccountEditor(
      title:title,fields:fields,data:data,requiredFields:requiredFields,gps:gps,
      location:gps?locations[id]:null,save:(body) async {await call(path,method:method,body:body);},
      sessionError:widget.sessionError,
    ));
    if(mounted && changed==true) {
      tandoToast(context,'Đã lưu thông tin.');
      await load();
    }
  }
  Future<void> remove(Map<String,dynamic> item) async {
    if(busy) return;
    final confirmed=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
      title:const Text('Xóa địa chỉ này?'),actions:[
        TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Hủy')),
        FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Xóa')),
      ],
    ));
    if(!mounted||confirmed!=true||busy) return;
    setState(() {busy=true;message=null;});
    try {
      await call('addresses/${itemId(item)}',method:'DELETE');
      if(mounted) {tandoToast(context,'Đã xóa địa chỉ.');setState(()=>busy=false);await load();}
    } catch(e) {
      if(mounted){
        tandoToast(context,authMessage(e),error:true);
        if(e is AuthFailure&&e.invalidSession){widget.sessionError(e);}
      }
    }
    finally {if(mounted) setState(()=>busy=false);}
  }
  Widget summary(String label,Map<String,dynamic>? source,String key,{int? maxLines}) =>
    SummaryField(label:label,value:asText(source?[key]),maxLines:maxLines);
  Widget editIcon(String title,VoidCallback onEdit)=>IconButton(
    tooltip:'Sửa $title',onPressed:busy?null:onEdit,icon:const Icon(Icons.edit_outlined));
  @override
  Widget build(BuildContext context)=>ListView(padding:const EdgeInsets.all(12),children:[
    Card(margin:const EdgeInsets.only(bottom:10),child:ListTile(
      leading:CircleAvatar(backgroundColor:Theme.of(context).colorScheme.primaryContainer,
        child:Icon(Icons.person_outline,color:Theme.of(context).colorScheme.onPrimaryContainer)),
      title:Text(asText(profile?['name']).isEmpty?'Tài khoản khách hàng':asText(profile?['name']),
        style:Theme.of(context).textTheme.titleMedium),
      subtitle:Text(widget.account.email),
    )),
    if(widget.changeNpp!=null) Card(child:ListTile(
      leading:const Icon(Icons.swap_horiz),title:const Text('Đổi nhà phân phối'),
      subtitle:Text(widget.nppName??'Nhà phân phối hiện tại',maxLines:2,overflow:TextOverflow.ellipsis),
      trailing:const Icon(Icons.chevron_right),onTap:widget.changeNpp)),
    if(busy) const LinearProgressIndicator(),
    if(message!=null) Padding(padding:const EdgeInsets.symmetric(vertical:8),child:Text(message!)),
    if(profile==null) TextButton(onPressed:busy?null:refresh,child:const Text('Tải lại hồ sơ')),
    if(profile!=null) ...[
      SummaryCard(title:'Hồ sơ khách hàng',icon:Icons.badge_outlined,
        action:editIcon('Hồ sơ khách hàng',()=>edit('Sửa hồ sơ khách hàng',
          _profileFields,profile,'profile','PATCH',requiredFields:const {'name'})),
        children:[
          summary('Cửa hàng',profile,'storeName'),
          CompactPair(first:summary('Điện thoại',profile,'phone'),second:summary('Zalo',profile,'zalo')),
        ]),
      SummaryCard(title:'Thông tin xuất hóa đơn',icon:Icons.receipt_long_outlined,
        action:editIcon('Thông tin xuất hóa đơn',()=>edit('Sửa thông tin xuất hóa đơn',
          _invoiceFields,invoice,'invoice','PUT')),children:[
          if(invoice==null)const Text('Chưa cập nhật thông tin hóa đơn.')
          else ...[
            summary('Tên đơn vị / người mua',invoice,'legalName'),
            summary('Mã số thuế',invoice,'taxCode'),
            summary('Địa chỉ xuất hóa đơn',invoice,'billingAddress',maxLines:3),
            summary('Email nhận hóa đơn',invoice,'invoiceEmail'),
          ],
        ]),
      Row(children:[
        Expanded(child:Text('Địa chỉ giao hàng',style:Theme.of(context).textTheme.titleMedium)),
        IconButton(tooltip:'Thêm địa chỉ',onPressed:busy?null:()=>edit('Thêm địa chỉ',_addressFields,null,
          'addresses','POST',requiredFields:const {'label','recipient','phone','address'},gps:true),
          icon:const Icon(Icons.add_circle_outline)),
      ]),
      if(addresses.isEmpty) const Padding(padding:EdgeInsets.all(8),child:Text('Chưa có địa chỉ.')),
      for(final item in addresses) SummaryCard(
        title:asText(item['label']),icon:Icons.location_on_outlined,
        action:PopupMenuButton<String>(
          tooltip:'Thao tác địa chỉ',enabled:!busy,
          onSelected:(value){
            if(value=='edit'){
              edit('Sửa địa chỉ',_addressFields,item,'addresses/${itemId(item)}','PUT',
                requiredFields:const {'label','recipient','phone','address'},gps:true);
            }else if(value=='delete'){
              remove(item);
            }
          },
          itemBuilder:(_)=>const [
            PopupMenuItem(value:'edit',child:Text('Sửa địa chỉ')),
            PopupMenuItem(value:'delete',child:Text('Xóa địa chỉ')),
          ],
        ),children:[
          CompactPair(first:summary('Người nhận',item,'recipient'),second:summary('Điện thoại',item,'phone')),
          summary('Địa chỉ',item,'address',maxLines:4),
          if(locations.containsKey(item['id']))const Row(children:[
            Icon(Icons.my_location,size:16),SizedBox(width:6),Expanded(child:Text('Đã lưu vị trí')),
          ]),
        ]),
    ],
    const Divider(height:32),
    ListTile(leading:const Icon(Icons.system_update_outlined),title:const Text('Kiểm tra cập nhật'),
      onTap:widget.checkUpdate,enabled:widget.checkUpdate!=null),
    ListTile(leading:const Icon(Icons.logout),title:const Text('Đăng xuất'),onTap:widget.logout),
  ]);
}

class _AccountEditor extends StatefulWidget {
  const _AccountEditor({required this.title,required this.fields,required this.data,required this.requiredFields,
    required this.gps,required this.location,required this.save,required this.sessionError});
  final String title;
  final List<_Field> fields;
  final Map<String,dynamic>? data,location;
  final Set<String> requiredFields;
  final bool gps;
  final Future<void> Function(Map<String,Object?>) save;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_AccountEditor> createState()=>_AccountEditorState();
}
class _AccountEditorState extends State<_AccountEditor> {
  late final controllers={for(final f in widget.fields) f.$1:TextEditingController(text:asText(widget.data?[f.$1]))};
  static const _locationChannel=NativeChannel('vn.tando/delivery_location');
  late double? latitude=(widget.location?['latitude'] as num?)?.toDouble();
  late double? longitude=(widget.location?['longitude'] as num?)?.toDouble();
  bool busy=false,locating=false;
  bool get locked=>busy||locating;
  @override
  void dispose(){for(final controller in controllers.values){controller.dispose();}super.dispose();}
  Future<void> locate() async {
    if(locked||(!NativeChannel.available&&!browserLocationAvailable)) return;
    setState(()=>locating=true);
    try{
      final value=NativeChannel.available
          ? await _locationChannel.invokeMapMethod<String,dynamic>('current')
          : await browserLocation();
      final lat=value?['latitude'],lng=value?['longitude'];
      if(lat is! num||lng is! num||!lat.isFinite||!lng.isFinite||lat< -90||lat>90||lng< -180||lng>180){
        throw const FormatException('location');
      }
      if(mounted) setState(() {latitude=lat.toDouble();longitude=lng.toDouble();});
    } catch(_){
      if(mounted){tandoToast(context,'Không lấy được định vị. Kiểm tra quyền vị trí hoặc bật GPS.',error:true);}
    } finally{if(mounted) setState(()=>locating=false);}
  }
  Future<void> save() async {
    if(locked) return;
    if(widget.requiredFields.any((k)=>controllers[k]!.text.trim().isEmpty)){
      tandoToast(context,'Vui lòng nhập đủ thông tin bắt buộc.',error:true);return;
    }
    setState(()=>busy=true);
    try{
      await widget.save({for(final e in controllers.entries)e.key:e.value.text.trim(),
        if(widget.gps) 'latitude':latitude,if(widget.gps) 'longitude':longitude});
      if(mounted) Navigator.pop(context,true);
    } catch(e){
      if(!mounted) return;
      setState(()=>busy=false);
      tandoToast(context,authMessage(e),error:true);
      if(e is AuthFailure&&e.invalidSession){Navigator.pop(context,false);widget.sessionError(e);}
    }
  }
  Widget input(_Field field)=>TextField(
    controller:controllers[field.$1],enabled:!locked,maxLength:field.$3,keyboardType:field.$4,
    maxLines:field.$1=='address'||field.$1=='billingAddress'?2:1,
    decoration:InputDecoration(labelText:field.$2,border:const OutlineInputBorder(),counterText:''),
    onChanged:widget.gps&&field.$1=='address'?(_){if(latitude!=null) setState(() {latitude=null;longitude=null;});}:null,
  );
  List<Widget> inputs(){
    final fields=widget.fields;
    if(identical(fields,_profileFields)){
      return [input(fields[0]),input(fields[1]),CompactPair(first:input(fields[2]),second:input(fields[3]))];
    }
    if(identical(fields,_addressFields)){
      return [input(fields[0]),CompactPair(first:input(fields[1]),second:input(fields[2])),input(fields[3])];
    }
    return [for(final field in fields)input(field)];
  }
  @override
  Widget build(BuildContext context)=>PopScope(canPop:!locked,child:AlertDialog(
    insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
    titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
    contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
    actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
    title:Text(widget.title),
    content:SizedBox(width:420,child:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
      for(final field in inputs())Padding(padding:const EdgeInsets.only(bottom:12),child:field),
      if(widget.gps) ...[
        if(NativeChannel.available||browserLocationAvailable)
          OutlinedButton.icon(onPressed:locked?null:locate,icon:const Icon(Icons.my_location),
            label:Text(locating?'Đang lấy vị trí…':'Lấy vị trí hiện tại'))
        else const Text('Trình duyệt chưa hỗ trợ định vị. Anh/chị vẫn có thể nhập địa chỉ.'),
        const Text('Chỉ lưu vị trí khi bấm Lưu địa chỉ. Không theo dõi nền.'),
        if(latitude!=null&&longitude!=null) Row(children:[
          Expanded(child:Text('Vị trí: ${latitude!.toStringAsFixed(5)}, ${longitude!.toStringAsFixed(5)}')),
          IconButton(tooltip:'Bỏ vị trí',onPressed:locked?null:()=>setState(() {latitude=null;longitude=null;}),icon:const Icon(Icons.close)),
        ]),
      ],
      if(locked) const LinearProgressIndicator(),
    ]))),
    actions:[
      TextButton(onPressed:locked?null:()=>Navigator.pop(context,false),child:const Text('Hủy')),
      FilledButton(onPressed:locked?null:save,child:Text(widget.gps?'Lưu địa chỉ':'Lưu')),
    ],
  ));
}
