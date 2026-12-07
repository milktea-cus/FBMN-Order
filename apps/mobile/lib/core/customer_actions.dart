import 'package:flutter/material.dart';
import 'catalog_panel.dart' show asText, rows;
import 'ui_feedback.dart';

String? contactNumber(Object? raw){
  if(raw is! String)return null;
  var phone=raw.trim().replaceAll(RegExp(r'[ .()-]'),'');
  if(phone.startsWith('+84'))phone='0${phone.substring(3)}';
  return RegExp(r'^0[0-9]{9,10}$').hasMatch(phone)?phone:null;
}
bool hasGps(Map<String,dynamic> a){
  final lat=a['latitude'],lng=a['longitude'];
  return lat is num&&lng is num&&lat.isFinite&&lng.isFinite&&lat>=-90&&lat<=90&&lng>=-180&&lng<=180;
}
List<Map<String,dynamic>> contactAddresses(Map<String,dynamic> customer){
  final raw=customer['addresses'];
  if(raw is! List)return [];
  final list=rows(raw).where((a)=>hasGps(a)||asText(a['address']).trim().isNotEmpty).toList();
  return [...list.where((a)=>a['isDefault']==true),...list.where((a)=>a['isDefault']!=true)];
}
Future<void> openContact(BuildContext context,String phone,String kind)async{
  try{await utilityChannel.invokeMethod<void>('contact',{'phone':phone,'kind':kind});}
  catch(_){if(context.mounted)tandoToast(context,'Không mở được ứng dụng liên hệ.',error:true);}
}
Future<void> openDirections(BuildContext context,List<Map<String,dynamic>> addresses)async{
  if(addresses.isEmpty)return;
  Map<String,dynamic>? chosen=addresses.first;
  if(addresses.length>1){
    chosen=await showDialog<Map<String,dynamic>>(context:context,builder:(ctx)=>AlertDialog(
      insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),
      title:const Text('Chọn địa chỉ chỉ đường'),
      content:SingleChildScrollView(child:Column(mainAxisSize:MainAxisSize.min,children:[
        for(final a in addresses)ListTile(leading:Icon(hasGps(a)?Icons.my_location:Icons.place_outlined),
          title:Text('${asText(a['label'])}${a['isDefault']==true?' (mặc định)':''}'),
          subtitle:Text(asText(a['address'])),onTap:()=>Navigator.pop(ctx,a)),
      ])),actions:[TextButton(onPressed:()=>Navigator.pop(ctx),child:const Text('Đóng'))]));
  }
  if(chosen==null||!context.mounted)return;
  try{
    final gps=hasGps(chosen);
    await utilityChannel.invokeMethod<void>('directions',{'address':asText(chosen['address']),
      'latitude':gps?chosen['latitude']:null,'longitude':gps?chosen['longitude']:null});
  }catch(_){if(context.mounted)tandoToast(context,'Không mở được bản đồ.',error:true);}
}
class CustomerContactActions extends StatelessWidget{
  const CustomerContactActions({super.key,required this.customer});
  final Map<String,dynamic> customer;
  @override
  Widget build(BuildContext context){
    final phone=contactNumber(customer['phone']),zalo=contactNumber(customer['zalo']);
    final addresses=contactAddresses(customer);
    if(phone==null&&zalo==null&&addresses.isEmpty)return const SizedBox.shrink();
    return Wrap(alignment:WrapAlignment.end,spacing:4,children:[
      if(phone!=null)IconButton(tooltip:'Gọi khách',icon:const Icon(Icons.phone_outlined),onPressed:()=>openContact(context,phone,'call')),
      if(zalo!=null)IconButton(tooltip:'Zalo khách',icon:const Icon(Icons.chat_bubble_outline),onPressed:()=>openContact(context,zalo,'zalo')),
      if(addresses.isNotEmpty)IconButton(tooltip:'Chỉ đường',icon:const Icon(Icons.directions_outlined),onPressed:()=>openDirections(context,addresses)),
    ]);
  }
}
