import 'package:flutter/material.dart';
import 'admin_client.dart';
import 'auth_api.dart';
import 'catalog_panel.dart' show asText, itemId, rows;

const lineLabels={'NOTEBOOK':'Tập Vở','STATIONERY':'VPP','UNKNOWN':'Chưa xác định'};
class SalesFilters {
  const SalesFilters({this.productId,this.productName,this.sku='',this.sort='DEFAULT',this.productLine});
  final String? productId,productName,productLine;
  final String sku,sort;
  Map<String,Object?> get data=>{if(productId!=null)'productId':productId,
    if(sku.isNotEmpty)'sku':sku,if(sort!='DEFAULT')'sort':sort,if(productLine!=null)'productLine':productLine};
  String get label=>productId==null&&sku.isEmpty&&sort=='DEFAULT'&&productLine==null?'Lọc sản phẩm / doanh thu':
    [if(productLine!=null)lineLabels[productLine]??'Nhóm lớn',if(productId!=null)productName??'Sản phẩm',if(sku.isNotEmpty)'Mã $sku',
      if(sort!='DEFAULT')sort=='ASC'?'Doanh thu tăng':'Doanh thu giảm'].join(' · ');
}
Future<SalesFilters?> showSalesFilters(BuildContext context,AdminOrderClient client,
  ValueChanged<AuthFailure> sessionError,SalesFilters initial)=>
  showDialog<SalesFilters>(context:context,builder:(_)=>_SalesFilterDialog(client:client,sessionError:sessionError,initial:initial));

class _SalesFilterDialog extends StatefulWidget{
  const _SalesFilterDialog({required this.client,required this.sessionError,required this.initial});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  final SalesFilters initial;
  @override
  State<_SalesFilterDialog> createState()=>_SalesFilterDialogState();
}
class _SalesFilterDialogState extends State<_SalesFilterDialog>{
  late String? productId=widget.initial.productId,productName=widget.initial.productName;
  late String sort=widget.initial.sort;
  late String? productLine=widget.initial.productLine;
  late final sku=TextEditingController(text:widget.initial.sku);
  bool get valid=>sku.text.trim().isEmpty||RegExp(r'^[A-Za-z0-9._-]{1,100}$').hasMatch(sku.text.trim());
  @override
  void dispose(){sku.dispose();super.dispose();}
  Future<void> pick()async{
    final result=await showDialog<Map<String,dynamic>>(context:context,builder:(_)=>_SalesProductPicker(client:widget.client,sessionError:widget.sessionError));
    if(!mounted||result==null)return;
    setState((){productId=itemId(result);productName=asText(result['name']);});
  }
  @override
  Widget build(BuildContext context)=>AlertDialog(
    insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),
    title:const Text('Lọc doanh số'),
    content:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
      Row(children:[
        Expanded(child:OutlinedButton.icon(onPressed:pick,icon:const Icon(Icons.search),
          label:Text(productName??'Chọn sản phẩm (tất cả)',maxLines:2,overflow:TextOverflow.ellipsis))),
        if(productId!=null)IconButton(tooltip:'Bỏ lọc sản phẩm',onPressed:()=>setState((){productId=null;productName=null;}),icon:const Icon(Icons.close)),
      ]),
      const SizedBox(height:12),
      TextField(controller:sku,maxLength:100,onChanged:(_)=>setState((){}),
        decoration:InputDecoration(labelText:'Mã SKU chính xác',counterText:'',
          errorText:valid?null:'Mã không hợp lệ')),
      const SizedBox(height:12),
      DropdownButtonFormField<String>(initialValue:productLine??'',key:ValueKey(productLine),isExpanded:true,
        decoration:const InputDecoration(labelText:'Nhóm lớn'),
        items:[const DropdownMenuItem(value:'',child:Text('Tất cả nhóm')),
          for(final e in lineLabels.entries)DropdownMenuItem(value:e.key,child:Text(e.value))],
        onChanged:(v)=>setState(()=>productLine=v==''?null:v)),
      DropdownButtonFormField<String>(initialValue:sort,key:ValueKey(sort),isExpanded:true,decoration:const InputDecoration(labelText:'Sắp xếp'),
        items:const [DropdownMenuItem(value:'DEFAULT',child:Text('Mặc định')),
          DropdownMenuItem(value:'DESC',child:Text('Doanh thu cao → thấp')),
          DropdownMenuItem(value:'ASC',child:Text('Doanh thu thấp → cao'))],
        onChanged:(v){if(v!=null)setState(()=>sort=v);}),
    ])),
    actions:[
      TextButton(onPressed:()=>Navigator.pop(context,const SalesFilters()),child:const Text('Xóa bộ lọc')),
      TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Hủy')),
      FilledButton(onPressed:valid?()=>Navigator.pop(context,SalesFilters(productId:productId,productName:productName,
        sku:sku.text.trim(),sort:sort,productLine:productLine)):null,child:const Text('Áp dụng')),
    ],
  );
}
class _SalesProductPicker extends StatefulWidget{
  const _SalesProductPicker({required this.client,required this.sessionError});
  final AdminOrderClient client;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_SalesProductPicker> createState()=>_SalesProductPickerState();
}
class _SalesProductPickerState extends State<_SalesProductPicker>{
  final query=TextEditingController();
  List<Map<String,dynamic>> products=[];
  String applied='';
  int? next;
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
      final reply=await widget.client.call('catalog/products/search',method:'POST',body:{'query':search,'groupId':null,'offset':more?next:0});
      if(!mounted)return;
      setState((){final entries=rows(reply.data['products']);products=more?[...products,...entries]:entries;
        applied=search;next=reply.data['nextOffset'] as int?;});
    }catch(e){
      if(mounted){setState(()=>error=authMessage(e));if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);}
    }finally{if(mounted)setState(()=>busy=false);}
  }
  @override
  Widget build(BuildContext context)=>AlertDialog(
    insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),title:const Text('Chọn sản phẩm báo cáo'),
    content:SizedBox(width:480,child:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
      TextField(controller:query,maxLength:100,onSubmitted:(_)=>load(),decoration:InputDecoration(labelText:'Tìm tên / mã sản phẩm',counterText:'',
        suffixIcon:IconButton(onPressed:busy?null:()=>load(),icon:const Icon(Icons.search)))),
      if(busy)const LinearProgressIndicator(),if(error!=null)Text(error!),
      for(final product in products)ListTile(title:Text(asText(product['name'])),subtitle:Text('${asText(product['sku'])}${product['active']==false?' · Ngừng bán':''}'),
        onTap:busy?null:()=>Navigator.pop(context,product)),
      if(next!=null)TextButton(onPressed:busy?null:()=>load(more:true),child:const Text('Xem thêm')),
    ]))),
    actions:[TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Đóng'))],
  );
}
