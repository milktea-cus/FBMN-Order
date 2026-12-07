import 'package:flutter/material.dart';
import 'admin_client.dart';
import 'auth_api.dart';
import 'catalog_panel.dart' show row, rows, itemId, asText;
import 'ui_feedback.dart';
import 'compact_ui.dart';

String customerAccountLabel(Map<String,dynamic> c) => switch(c['accountState']){
  'MANUAL' => 'Chưa có tài khoản',
  'PENDING' => 'Chờ xác minh email',
  'LOCKED' => 'Tài khoản đã khóa',
  'LINKED' => 'Đã có tài khoản',
  _ => c['active']==false?'Tài khoản đã khóa':c['code']==null?'Chưa có tài khoản':'Đã có tài khoản',
};
bool manualCustomer(Map<String,dynamic> c)=>c['accountState']=='MANUAL'||c['accountState']=='PENDING';

Future<Map<String,dynamic>?> editManualCustomer(BuildContext context,AdminOrderClient client,
  ValueChanged<AuthFailure> sessionError,{Map<String,dynamic>? initial}) =>
  showDialog<Map<String,dynamic>>(context:context,barrierDismissible:false,builder:(_)=>
    _CustomerEditor(client:client,sessionError:sessionError,initial:initial));

class _CustomerEditor extends StatefulWidget{
  const _CustomerEditor({required this.client,required this.sessionError,this.initial});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  final Map<String,dynamic>? initial;
  @override
  State<_CustomerEditor> createState()=>_CustomerEditorState();
}
class _CustomerEditorState extends State<_CustomerEditor>{
  late final name=TextEditingController(text:asText(widget.initial?['name']));
  late final store=TextEditingController(text:asText(widget.initial?['storeName']));
  late final phone=TextEditingController(text:asText(widget.initial?['phone']));
  late final zalo=TextEditingController(text:asText(widget.initial?['zalo']));
  late final notes=TextEditingController(text:asText(widget.initial?['notes']));
  late final address=TextEditingController(text:_address());
  String _address(){
    final data=widget.initial?['addresses'];
    final list=data is List?rows(data):<Map<String,dynamic>>[];
    return list.isEmpty?'':asText(list.first['address']);
  }
  Map<String,Object?>? pending;
  bool busy=false;
  String? error;
  @override
  void dispose(){
    for(final c in [name,store,phone,zalo,notes,address]){c.dispose();}
    super.dispose();
  }
  Future<void> save()async{
    if(busy||name.text.trim().isEmpty)return;
    final body=pending??={'operationId':operationId(),'name':name.text.trim(),'storeName':store.text.trim(),
      'phone':phone.text.trim(),'zalo':zalo.text.trim(),'notes':notes.text.trim(),'address':address.text.trim(),
      if(widget.initial!=null)'revision':widget.initial!['updatedAt']};
    setState(()=>busy=true);
    try{
      final path=widget.initial==null?'customers/create':'customers/${itemId(widget.initial!)}/edit';
      final result=row((await widget.client.call(path,method:'POST',body:body)).data['customer']);
      if(!mounted)return;
      tandoToast(context,'Đã lưu khách hàng.');
      Navigator.pop(context,result);
    }catch(e){
      if(!mounted)return;
      setState((){
        error=authMessage(e);
        if(e is AuthFailure&&e.status>=400&&e.status<500){pending=null;}
      });
      if(e is AuthFailure&&e.invalidSession){widget.sessionError(e);}
    }finally{if(mounted)setState(()=>busy=false);}
  }
  @override
  Widget build(BuildContext context){
    final enabled=!busy&&pending==null;
    return PopScope(canPop:enabled,child:AlertDialog(
      insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),
      contentPadding:const EdgeInsets.fromLTRB(12,8,12,8),
      title:Text(widget.initial==null?'Thêm khách hàng':'Sửa hồ sơ khách'),
      content:SizedBox(width:500,child:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
        TextField(controller:name,enabled:enabled,maxLength:120,onChanged:(_)=>setState((){}),
          decoration:const InputDecoration(labelText:'Tên khách *',counterText:'')),
        const SizedBox(height:12),
        TextField(controller:store,enabled:enabled,maxLength:120,decoration:const InputDecoration(labelText:'Tên cửa hàng',counterText:'')),
        const SizedBox(height:12),
        CompactPair(
          first:TextField(controller:phone,enabled:enabled,maxLength:32,keyboardType:TextInputType.phone,decoration:const InputDecoration(labelText:'Số điện thoại',counterText:'')),
          second:TextField(controller:zalo,enabled:enabled,maxLength:32,keyboardType:TextInputType.phone,decoration:const InputDecoration(labelText:'Zalo (tùy chọn)',counterText:''))),
        const SizedBox(height:12),
        TextField(controller:address,enabled:enabled,maxLength:500,maxLines:2,decoration:const InputDecoration(labelText:'Địa chỉ chính',counterText:'')),
        const SizedBox(height:12),
        TextField(controller:notes,enabled:enabled,maxLength:1000,maxLines:2,decoration:const InputDecoration(labelText:'Ghi chú',counterText:'')),
        if(error!=null)Text(error!),
        if(pending!=null&&!busy)const Text('Chưa xác định kết quả. Thử lại cùng yêu cầu để không tạo khách trùng.'),
        if(busy)const LinearProgressIndicator(),
      ]))),
      actions:[TextButton(onPressed:enabled?()=>Navigator.pop(context):null,child:const Text('Hủy')),
        FilledButton(onPressed:!busy&&name.text.trim().isNotEmpty?save:null,child:Text(pending!=null?'Thử lại':'Lưu khách'))],
    ));
  }
}

Future<bool?> activateManualCustomer(BuildContext context,AdminOrderClient client,
  ValueChanged<AuthFailure> sessionError,Map<String,dynamic> customer) =>
  showDialog<bool>(context:context,barrierDismissible:false,builder:(_)=>
    _ActivationDialog(client:client,sessionError:sessionError,customer:customer));

class _ActivationDialog extends StatefulWidget{
  const _ActivationDialog({required this.client,required this.sessionError,required this.customer});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  final Map<String,dynamic> customer;
  @override
  State<_ActivationDialog> createState()=>_ActivationDialogState();
}
class _ActivationDialogState extends State<_ActivationDialog>{
  late final email=TextEditingController(text:asText(widget.customer['activationEmail']));
  bool busy=false;
  String? error;
  Map<String,Object?>? pending;
  @override
  void dispose(){email.dispose();super.dispose();}
  bool get valid=>RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(email.text.trim());
  Future<void> save({bool cancel=false})async{
    if(busy||(!cancel&&!valid&&pending==null))return;
    final body=pending??={'operationId':operationId(),'email':cancel?null:email.text.trim().toLowerCase()};
    setState(()=>busy=true);
    try{
      await widget.client.call('customers/${itemId(widget.customer)}/activation',method:'POST',body:body);
      if(!mounted)return;
      tandoToast(context,body['email']==null?'Đã hủy yêu cầu.':'Đã tạo yêu cầu kích hoạt.');
      Navigator.pop(context,true);
    }catch(e){
      if(!mounted)return;
      setState((){
        error=authMessage(e);
        if(e is AuthFailure&&e.status>=400&&e.status<500){pending=null;}
      });
      if(e is AuthFailure&&e.invalidSession){widget.sessionError(e);}
    }finally{if(mounted)setState(()=>busy=false);}
  }
  @override
  Widget build(BuildContext context){
    final enabled=!busy&&pending==null;
    return PopScope(canPop:enabled,child:AlertDialog(
      insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),
      title:const Text('Tạo tài khoản khách'),
      content:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
        const Text('Nhập đúng email của khách. Khách đăng ký bằng email này, xác minh OTP và đăng nhập; hệ thống tự cấp mã, giữ toàn bộ đơn cũ. Không cần mã mời.'),
        TextField(controller:email,enabled:enabled,keyboardType:TextInputType.emailAddress,maxLength:254,
          onChanged:(_)=>setState((){}),decoration:const InputDecoration(labelText:'Email khách hàng',counterText:'')),
        const Text('Yêu cầu có hiệu lực 7 ngày. Mật khẩu do khách tự đặt.'),
        if(error!=null)Text(error!),
        if(busy)const LinearProgressIndicator(),
      ])),
      actions:[
        if(widget.customer['accountState']=='PENDING')TextButton(onPressed:enabled?()=>save(cancel:true):null,child:const Text('Hủy kích hoạt')),
        TextButton(onPressed:enabled?()=>Navigator.pop(context):null,child:const Text('Đóng')),
        FilledButton(onPressed:!busy&&(pending!=null||valid)?()=>save():null,child:Text(pending!=null?'Thử lại':'Xác nhận email')),
      ],
    ));
  }
}

Future<Map<String,dynamic>?> pickOrderCustomer(BuildContext context,AdminOrderClient client,ValueChanged<AuthFailure> sessionError)=>
  showDialog<Map<String,dynamic>>(context:context,builder:(_)=>_CustomerPicker(client:client,sessionError:sessionError));

class _CustomerPicker extends StatefulWidget{
  const _CustomerPicker({required this.client,required this.sessionError});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_CustomerPicker> createState()=>_CustomerPickerState();
}
class _CustomerPickerState extends State<_CustomerPicker>{
  final query=TextEditingController();
  List<Map<String,dynamic>> entries=[];
  int? next;
  String applied='';
  bool busy=false;
  String? error;
  @override
  void initState(){super.initState();load();}
  @override
  void dispose(){query.dispose();super.dispose();}
  Future<void> load({bool more=false})async{
    if(busy||(more&&next==null))return;
    setState((){busy=true;error=null;});
    try{
      final search=more?applied:query.text.trim();
      final reply=await widget.client.call('customers/search',method:'POST',body:{'query':search,'filter':'ALL','offset':more?next:0});
      if(!mounted)return;
      setState((){applied=search;entries=more?[...entries,...rows(reply.data['customers'])]:rows(reply.data['customers']);
        next=reply.data['nextOffset'] as int?;});
    }catch(e){
      if(mounted)setState(()=>error=authMessage(e));
      if(e is AuthFailure&&e.invalidSession){widget.sessionError(e);}
    }finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> choose(Map<String,dynamic> c)async{
    if(busy)return;
    setState(()=>busy=true);
    try{
      final result=row((await widget.client.call('customers/${itemId(c)}')).data['customer']);
      if(mounted)Navigator.pop(context,result);
    }catch(e){
      if(mounted)setState(()=>error=authMessage(e));
      if(e is AuthFailure&&e.invalidSession){widget.sessionError(e);}
    }finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> add()async{
    final c=await editManualCustomer(context,widget.client,widget.sessionError);
    if(mounted&&c!=null)Navigator.pop(context,c);
  }
  @override
  Widget build(BuildContext context)=>AlertDialog(
    insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),
    title:const Text('Chọn khách hàng'),
    content:SizedBox(width:500,child:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
      TextField(controller:query,maxLength:100,onSubmitted:(_)=>load(),
        decoration:InputDecoration(labelText:'Tìm khách theo tên, mã, số điện thoại',counterText:'',
          suffixIcon:IconButton(onPressed:busy?null:()=>load(),icon:const Icon(Icons.search)))),
      TextButton.icon(onPressed:busy?null:add,icon:const Icon(Icons.person_add),label:const Text('Thêm khách hàng')),
      if(busy)const LinearProgressIndicator(),if(error!=null)Text(error!),
      for(final c in entries)ListTile(title:Text(asText(c['storeName']).isEmpty?asText(c['name']):asText(c['storeName'])),
        subtitle:Text('${asText(c['phone'])} · ${customerAccountLabel(c)}'),onTap:busy?null:()=>choose(c)),
      if(next!=null)TextButton(onPressed:busy?null:()=>load(more:true),child:const Text('Xem thêm')),
    ]))),
    actions:[TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Đóng'))],
  );
}
