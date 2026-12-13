import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'retained_tabs.dart';
import 'ui_feedback.dart';
import 'platform/native_channel.dart';

bool validContactPhone(String phone) => RegExp(r'^0[0-9]{9,10}$').hasMatch(phone);

class ContactSettings extends StatefulWidget {
  const ContactSettings({super.key, required this.api, required this.token, required this.sessionError});
  final AuthApi api;
  final String token;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<ContactSettings> createState() => _ContactSettingsState();
}
class _ContactSettingsState extends State<ContactSettings> with RetainedReads<ContactSettings> {
  @override
  AuthApi get retainedApi=>widget.api;
  @override
  Set<ReadDomain> get retainedDomains=>{ReadDomain.contact};
  @override
  Duration get retainedTtl=>const Duration(minutes:30);
  @override
  bool get retainedBusy=>busy||editing;
  @override
  Future<void> reloadRetained()=>load();

  String savedValue='';
  String? error;
  bool busy=false,loaded=false,editing=false;
  @override
  void initState(){super.initState();load();}
  Future<String> request({String? phone})async{
    final reply=await widget.api.call('/api/v1/admin/settings/contact',token:widget.token,
      method:phone==null?'GET':'PUT',body:phone==null?null:{'phone':phone});
    final value=reply.data['phone'];
    if(value is! String||(value.isNotEmpty&&!validContactPhone(value)))throw const AuthFailure('invalid_response');
    return value;
  }
  Future<void> load()async{
    if(retainedBusy)return;
    retainedReadStarted();
    setState((){busy=true;error=null;});
    try{
      final value=await request();
      retainedReadCheck();
      if(mounted)setState((){savedValue=value;loaded=true;retainedReadSucceeded();});
    }catch(e){
      if(mounted){
        setState(()=>error=authMessage(e));
        if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);
      }
    }finally{if(mounted){setState(()=>busy=false);retainedFinished();}}
  }
  Future<void> edit()async{
    if(retainedBusy||!loaded)return;
    setState(()=>editing=true);
    final result=await showDialog<String>(context:context,barrierDismissible:false,builder:(_)=>_ContactEditor(
      initial:savedValue,save:(phone)=>request(phone:phone),sessionError:widget.sessionError));
    if(!mounted)return;
    setState(()=>editing=false);
    if(result!=null){
      setState((){savedValue=result;error=null;});
      tandoToast(context,'Đã lưu số liên hệ.');
      await load();
    }
    if(mounted)retainedFinished();
  }
  @override
  Widget build(BuildContext context)=>Column(children:[
    ListTile(
      leading:const Icon(Icons.support_agent_outlined),
      title:const Text('Liên hệ hỗ trợ'),
      // A confirmed PUT or a previous successful GET remains visible if
      // a subsequent read fails. Do not confuse a refresh error with a save failure.
      subtitle:loaded?Column(crossAxisAlignment:CrossAxisAlignment.start,children:[
        Text(savedValue.isEmpty?'Chưa thiết lập':savedValue),
        if(error!=null)Text('Chưa tải lại được: $error',
          style:Theme.of(context).textTheme.bodySmall),
      ]):Text(error??'Đang tải…'),
      trailing:busy?const SizedBox(width:20,height:20,child:CircularProgressIndicator(strokeWidth:2)):
        loaded&&error!=null?IconButton(tooltip:'Tải lại số liên hệ',icon:const Icon(Icons.refresh),
          onPressed:retainedBusy?null:(){refreshReads(retainedApi,retainedDomains);load();}):
        Icon(loaded?Icons.chevron_right:Icons.refresh),
      onTap:retainedBusy?null:loaded?edit:(){
        refreshReads(retainedApi,retainedDomains);load();
      },
    ),
  ]);
}
class _ContactEditor extends StatefulWidget{
  const _ContactEditor({required this.initial,required this.save,required this.sessionError});
  final String initial;
  final Future<String> Function(String) save;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<_ContactEditor> createState()=>_ContactEditorState();
}
class _ContactEditorState extends State<_ContactEditor>{
  late final controller=TextEditingController(text:widget.initial);
  bool busy=false;
  String? error;
  @override
  void dispose(){controller.dispose();super.dispose();}
  Future<void> save()async{
    if(busy)return;
    final phone=controller.text.trim();
    if(phone.isNotEmpty&&!validContactPhone(phone)){
      setState(()=>error='Nhập số điện thoại Việt Nam hợp lệ hoặc để trống.');return;
    }
    setState((){busy=true;error=null;});
    try{
      final value=await widget.save(phone);
      if(mounted)Navigator.pop(context,value);
    }catch(e){
      if(!mounted)return;
      setState(()=>error=authMessage(e));
      if(e is AuthFailure&&e.invalidSession){Navigator.pop(context);widget.sessionError(e);}
    }finally{if(mounted)setState(()=>busy=false);}
  }
  @override
  Widget build(BuildContext context)=>PopScope(canPop:!busy,child:AlertDialog(
    insetPadding:const EdgeInsets.symmetric(horizontal:12,vertical:16),
    title:const Text('Số điện thoại hỗ trợ'),
    content:SizedBox(width:420,child:SingleChildScrollView(child:Column(
      crossAxisAlignment:CrossAxisAlignment.stretch,mainAxisSize:MainAxisSize.min,children:[
        const Text('Gọi điện và Zalo. Để trống để ẩn số.'),
        const SizedBox(height:12),
        TextField(controller:controller,enabled:!busy,keyboardType:TextInputType.phone,maxLength:20,
          decoration:InputDecoration(labelText:'Số liên hệ',hintText:'09xxxxxxxx',counterText:'',errorText:error)),
        if(busy)const LinearProgressIndicator(),
      ],
    ))),
    actions:[
      TextButton(onPressed:busy?null:()=>Navigator.pop(context),child:const Text('Hủy')),
      FilledButton(onPressed:busy?null:save,child:const Text('Lưu số liên hệ')),
    ],
  ));
}

class ContactButton extends StatefulWidget {
  const ContactButton({super.key, required this.api, required this.token, required this.sessionError, this.tooltip = 'Liên hệ'});
  final String tooltip;
  final AuthApi api;
  final String token;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<ContactButton> createState() => _ContactButtonState();
}
class _ContactButtonState extends State<ContactButton> {
  bool busy = false;
  Future<void> open() async {
    if (busy) {
      return;
    }
    setState(() => busy = true);
    try {
      final reply = await widget.api.call('/api/v1/me/contact', token: widget.token);
      final phone = reply.data['phone'];
      if (!mounted) {
        return;
      }
      if (phone == '') {
        tandoToast(context, 'Cửa hàng chưa thiết lập số liên hệ.');
        return;
      }
      if (phone is! String || !validContactPhone(phone)) {
        throw const AuthFailure('invalid_response');
      }
      final kind = await showDialog<String>(context: context, builder: (ctx) => AlertDialog(
        insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
        titlePadding: const EdgeInsets.fromLTRB(16, 16, 16, 8),
        contentPadding: const EdgeInsets.fromLTRB(12, 8, 12, 8),
        actionsPadding: const EdgeInsets.fromLTRB(8, 0, 8, 8),
        title: const Text('Liên hệ nhà phân phối'),
        content: Column(mainAxisSize: MainAxisSize.min, children: [
          if (NativeChannel.available) ...[
            Text(phone),
            ListTile(leading: const Icon(Icons.phone_outlined), title: const Text('Gọi điện'),
              onTap: () => Navigator.pop(ctx, 'call')),
            ListTile(leading: const Icon(Icons.chat_outlined), title: const Text('Nhắn Zalo'),
              onTap: () => Navigator.pop(ctx, 'zalo')),
          ] else ...[
            SelectableText(phone),
            const Text('Sao chép số để liên hệ. Mở ứng dụng liên hệ trên Web sẽ được bổ sung sau.'),
          ],
        ]),
        actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Đóng'))],
      ));
      if (kind != null && mounted) {
        try {
          await utilityChannel.invokeMethod<void>('contact', {'phone': phone, 'kind': kind});
        } catch (_) {
          if (mounted) {
            tandoToast(context, 'Không mở được ứng dụng liên hệ.', error: true);
          }
        }
      }
    } catch (e) {
      if (mounted) {
        tandoToast(context, authMessage(e), error: true);
        if (e is AuthFailure && e.invalidSession) {
          widget.sessionError(e);
        }
      }
    } finally {
      if (mounted) {
        setState(() => busy = false);
      }
    }
  }
  @override
  Widget build(BuildContext context) => IconButton(tooltip: widget.tooltip, onPressed: busy ? null : open,
    icon: const Icon(Icons.phone_outlined));
}
