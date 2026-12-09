import 'dart:ui';
import 'package:flutter/material.dart';
import 'control_api.dart';

const purple=Color(0xff6844b0);
const ink=Color(0xff251c3b);
class Glass extends StatelessWidget {
  const Glass({super.key,required this.child});
  final Widget child;
  @override Widget build(BuildContext context)=>ClipRRect(
    borderRadius:BorderRadius.circular(20),child:BackdropFilter(filter:ImageFilter.blur(sigmaX:12,sigmaY:12),
      child:DecoratedBox(decoration:BoxDecoration(color:Colors.white.withValues(alpha:.82),
        border:Border.all(color:Colors.white),borderRadius:BorderRadius.circular(20)),
        child:child)));
}
String failureMessage(Object error)=>error is ControlFailure?error.message:'Thao tác không khả dụng. Kiểm tra kết nối rồi tải lại.';
void message(BuildContext context,String value)=>ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:Text(value)));
Future<bool> confirm(BuildContext context,String title,String description)async=>
  await showDialog<bool>(context:context,builder:(c)=>AlertDialog(title:Text(title),content:Text(description),actions:[
    TextButton(onPressed:()=>Navigator.pop(c,false),child:const Text('Hủy')),
    FilledButton(onPressed:()=>Navigator.pop(c,true),child:const Text('Xác nhận')),
  ]))??false;

Future<bool> ensureFresh(BuildContext context,ControlSession session)async{
  if(session.fresh)return true;
  final address=session.email;
  if(address==null)return false;
  final password=await showDialog<String>(context:context,builder:(_)=>PasswordDialog(address:address));
  if(password==null||password.isEmpty||!context.mounted||!session.authenticated)return false;
  await session.signIn(address,password,sameIdentity:true);
  return true;
}
class PasswordDialog extends StatefulWidget{
  const PasswordDialog({super.key,required this.address});
  final String address;
  @override State<PasswordDialog> createState()=>_PasswordDialogState();
}
class _PasswordDialogState extends State<PasswordDialog>{
  final controller=TextEditingController();
  @override void dispose(){controller.dispose();super.dispose();}
  @override Widget build(BuildContext context)=>AlertDialog(
    title:const Text('Xác thực lại Super Admin'),
    content:Column(mainAxisSize:MainAxisSize.min,children:[
      Text(widget.address),const SizedBox(height:12),
      TextField(controller:controller,obscureText:true,autocorrect:false,enableSuggestions:false,decoration:const InputDecoration(labelText:'Mật khẩu'),onSubmitted:(v)=>Navigator.pop(context,v)),
    ]),actions:[TextButton(onPressed:()=>Navigator.pop(context),child:const Text('Hủy')),
    FilledButton(onPressed:()=>Navigator.pop(context,controller.text),child:const Text('Xác thực'))]);
}
class InfoRow extends StatelessWidget{
  const InfoRow(this.label,this.value,{super.key});
  final String label;
  final Object? value;
  @override Widget build(BuildContext context)=>Padding(padding:const EdgeInsets.symmetric(vertical:5),child:Column(
    crossAxisAlignment:CrossAxisAlignment.start,children:[
      Text(label,style:Theme.of(context).textTheme.labelMedium?.copyWith(color:Colors.black54)),
      SelectableText(display(value)),
    ]));
}
class Section extends StatelessWidget{
  const Section(this.title,this.children,{super.key});
  final String title;
  final List<Widget> children;
  @override Widget build(BuildContext context)=>Card(child:Padding(padding:const EdgeInsets.all(16),
    child:Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
      Text(title,style:Theme.of(context).textTheme.titleMedium?.copyWith(color:purple,fontWeight:FontWeight.bold)),
      const SizedBox(height:10),...children,
    ])));
}
