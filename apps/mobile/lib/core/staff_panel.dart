import 'package:flutter/material.dart';
import 'admin_client.dart';
import 'auth_api.dart';
import 'catalog_panel.dart' show rows, asText, itemId;

const allStaff = '__all__';
const unassignedStaff = '__unassigned__';
Map<String,Object?> staffFilterBody(String value) => {
  if(value != allStaff) 'staffId': value == unassignedStaff ? null : value,
};

Future<String?> pickStaffFilter(BuildContext context, AdminOrderClient client,
    ValueChanged<AuthFailure> sessionError, String current,{bool historicalSales=false}) =>
  showDialog<String>(context:context,builder:(_)=>_StaffFilterDialog(
    client:client,sessionError:sessionError,current:current,historicalSales:historicalSales));

class _StaffFilterDialog extends StatefulWidget {
  const _StaffFilterDialog({required this.client,required this.sessionError,required this.current,required this.historicalSales});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  final String current;
  final bool historicalSales;
  @override
  State<_StaffFilterDialog> createState()=>_StaffFilterDialogState();
}
class _StaffFilterDialogState extends State<_StaffFilterDialog> {
  List<Map<String,dynamic>> staff=[];
  bool busy=true;
  String? error;
  @override
  void initState(){super.initState();load();}
  Future<void> load()async{
    setState((){busy=true;error=null;});
    try{
      final reply=await widget.client.call('staff');
      if(mounted)setState(()=>staff=rows(reply.data[widget.historicalSales?'salesStaff':'staff']));
    }catch(e){
      if(mounted){
        setState(()=>error=authMessage(e));
        if(e is AuthFailure && e.invalidSession)widget.sessionError(e);
      }
    }finally{if(mounted)setState(()=>busy=false);}
  }
  @override
  Widget build(BuildContext context)=>AlertDialog(title:const Text('Lọc theo nhân viên'),
    content:SizedBox(width:420,child:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
      if(busy)const LinearProgressIndicator(),
      if(error!=null)Text(error!),
      ListTile(title:const Text('Tất cả'),onTap:()=>Navigator.pop(context,allStaff)),
      ListTile(title:Text(widget.historicalSales?'Không có nhân viên ghi nhận doanh số':'Chưa phân công'),onTap:()=>Navigator.pop(context,unassignedStaff)),
      for(final s in staff)ListTile(title:Text(asText(s['email'])),
        subtitle:Text(s['former']==true?'Nhân viên cũ':s['active']==true?'Đang hoạt động':'Đã khóa'),
        trailing:widget.current==itemId(s)?const Icon(Icons.check):null,
        onTap:()=>Navigator.pop(context,itemId(s))),
    ]))),
    actions:[if(error!=null)TextButton(onPressed:busy?null:load,child:const Text('Thử lại')),
      TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Đóng'))]);
}

class StaffManagementPanel extends StatefulWidget {
  const StaffManagementPanel({super.key,required this.client,required this.sessionError});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<StaffManagementPanel> createState()=>_StaffManagementPanelState();
}
class _StaffManagementPanelState extends State<StaffManagementPanel> {
  final email=TextEditingController(), query=TextEditingController();
  List<Map<String,dynamic>> staff=[], invitations=[], customers=[];
  final selected=<String>{};
  String? target,error;
  String appliedQuery='';
  int? next;
  bool busy=false,paused=false;
  @override
  void initState(){super.initState();load();}
  @override
  void dispose(){email.dispose();query.dispose();super.dispose();}
  Future<void> run(Future<void> Function() task)async{
    if(busy)return;
    setState((){busy=true;error=null;});
    try{await task();}
    catch(e){
      if(mounted){
        setState(()=>error=authMessage(e));
        if(e is AuthFailure && e.invalidSession)widget.sessionError(e);
      }
    }finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> refreshStaff()async{
    final reply=await widget.client.call('staff');
    if(!mounted)return;
    setState((){
      paused=reply.data['paused']==true;
      staff=rows(reply.data['staff']);invitations=rows(reply.data['invitations']);
      if(paused){customers=[];selected.clear();next=null;target=null;}
      if(target!=unassignedStaff && !staff.any((s)=>itemId(s)==target && s['active']==true))target=null;
    });
  }
  Future<void> fetchCustomers({bool more=false})async{
    final search=more?appliedQuery:query.text.trim();
    final reply=await widget.client.call('customers/search',method:'POST',body:{
      'query':search,'filter':'ALL','offset':more?next!:0});
    if(!mounted)return;
    setState((){
      appliedQuery=search;
      customers=more?[...customers,...rows(reply.data['customers'])]:rows(reply.data['customers']);
      next=reply.data['nextOffset'] as int?;
    });
  }
  Future<void> load()=>run(()async{
    refreshReads(widget.client.api,{ReadDomain.crm});
    await refreshStaff();if(mounted&&!paused)await fetchCustomers();
  });
  Future<void> invite()=>run(()async{
    await widget.client.call('staff/invite',method:'POST',body:{'email':email.text.trim()});
    if(!mounted)return;
    email.clear();await refreshStaff();
  });
  Future<void> release(Map<String,dynamic> invitation)=>run(()async{
    try{
      await widget.client.call('staff/invite/release',method:'POST',body:{'email':asText(invitation['email']),'revision':asText(invitation['revision'])});
    }on AuthFailure catch(e){
      if(e.code=='staff_already_enrolled'||e.code=='access_conflict')await refreshStaff();
      rethrow;
    }
    if(mounted)await refreshStaff();
  });
  Future<void> lock(Map<String,dynamic> s)=>run(()async{
    await widget.client.call('staff/${itemId(s)}/lock',method:'POST',body:{'locked':s['active']==true,'revision':asText(s['lockRevision'])});
    if(!mounted)return;
    await refreshStaff();
  });
  Future<void> assign()async{
    final chosen=target;
    if(busy||chosen==null||selected.isEmpty)return;
    final ids=selected.toList();
    final confirmed=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
      title:const Text('Xác nhận phân công'),
      content:Text('Cập nhật ${ids.length} khách hàng. Doanh số của đơn đã tạo không chuyển sang nhân viên mới.'),
      actions:[TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Hủy')),
        FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Xác nhận'))]));
    if(!mounted||confirmed!=true)return;
    await run(()async{
      await widget.client.call('staff/assign',method:'POST',body:{'customerIds':ids,'staffId':chosen==unassignedStaff?null:chosen});
      if(!mounted)return;
      setState(()=>selected.clear());
      refreshReads(widget.client.api,{ReadDomain.crm,ReadDomain.orders,ReadDomain.reports});
      await refreshStaff();if(mounted&&!paused)await fetchCustomers();
    });
  }
  String assignedLabel(Object? id){
    if(id==null)return 'Chưa phân công';
    for(final s in staff){if(s['id']==id)return asText(s['email']);}
    return 'Nhân viên cũ';
  }
  @override
  Widget build(BuildContext context)=>Scaffold(appBar:AppBar(title:const Text('Quản lý nhân viên'),
    actions:[IconButton(tooltip:'Tải lại',onPressed:busy?null:load,icon:const Icon(Icons.refresh))]),
    body:ListView(padding:const EdgeInsets.all(12),children:[
      if(busy)const LinearProgressIndicator(),
      if(error!=null)Padding(padding:const EdgeInsets.symmetric(vertical:8),child:Text(error!)),
      if(paused)const Text('NPP đang tạm ngừng. Chỉ có thể khóa nhân viên để bảo vệ tài khoản.'),
      if(!paused)...[
      Text('Mời nhân viên',style:Theme.of(context).textTheme.titleMedium),
      const Text('Cấp lời mời cho email; thông báo cho nhân viên đăng ký bằng email này trong FBMN Sales. Hệ thống sẽ xác minh bằng OTP.'),
      const SizedBox(height:8),
      TextField(controller:email,enabled:!busy,keyboardType:TextInputType.emailAddress,decoration:const InputDecoration(labelText:'Email nhân viên')),
      FilledButton.icon(onPressed:busy?null:invite,icon:const Icon(Icons.person_add),label:const Text('Cấp lời mời')),
      for(final i in invitations)ListTile(title:Text(asText(i['email'])),
        subtitle:Text(i['renewalRequired']==true?'Cần cấp lại lời mời':'Chờ xác minh email'),
        trailing:TextButton(onPressed:busy?null:()=>release(i),child:const Text('Hủy lời mời'))),
      const Divider(),
      ],
      Text('Nhân viên',style:Theme.of(context).textTheme.titleMedium),
      for(final s in staff)Card(child:ListTile(title:Text(asText(s['email'])),
        subtitle:Text(paused?(s['active']==true?'Đang hoạt động':'Đã khóa'):'${s['active']==true?'Đang hoạt động':'Đã khóa'} · ${asText(s['customerCount'])} khách'),
        trailing:TextButton(onPressed:busy||(paused&&s['active']!=true)?null:()=>lock(s),child:Text(s['active']==true?'Khóa':'Mở khóa')))),
      if(!paused)...[
      const Divider(),
      Text('Phân công khách hàng',style:Theme.of(context).textTheme.titleMedium),
      const SizedBox(height:8),
      DropdownButtonFormField<String>(key:ValueKey(target),initialValue:target,isExpanded:true,
        decoration:const InputDecoration(labelText:'Nhân viên nhận khách'),
        items:[const DropdownMenuItem(value:unassignedStaff,child:Text('Bỏ phân công')),
          for(final s in staff.where((s)=>s['active']==true))DropdownMenuItem(value:itemId(s),child:Text(asText(s['email']),overflow:TextOverflow.ellipsis))],
        onChanged:busy?null:(v)=>setState(()=>target=v)),
      const SizedBox(height:8),
      TextField(controller:query,enabled:!busy,onSubmitted:(_)=>run(()=>fetchCustomers()),
        decoration:InputDecoration(labelText:'Tìm khách hàng',suffixIcon:IconButton(
          tooltip:'Tìm',onPressed:busy?null:()=>run(()=>fetchCustomers()),icon:const Icon(Icons.search)))),
      Text('Đã chọn ${selected.length} khách hàng'),
      FilledButton(onPressed:busy||target==null||selected.isEmpty?null:assign,child:const Text('Lưu phân công')),
      TextButton(onPressed:busy||selected.isEmpty?null:()=>setState(()=>selected.clear()),child:const Text('Bỏ chọn tất cả')),
      for(final c in customers)CheckboxListTile(value:selected.contains(itemId(c)),
        title:Text(asText(c['name'])),subtitle:Text(assignedLabel(c['assignedStaffId'])),
        onChanged:busy?null:(v)=>setState((){if(v==true){if(selected.length<100)selected.add(itemId(c));}else{selected.remove(itemId(c));}})),
      if(next!=null)TextButton(onPressed:busy?null:()=>run(()=>fetchCustomers(more:true)),child:const Text('Xem thêm')),
      ],
    ]));
}
