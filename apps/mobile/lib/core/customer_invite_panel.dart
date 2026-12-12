import 'dart:async';
import 'dart:typed_data';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'auth_api.dart';
import 'catalog_images.dart';
import 'ui_feedback.dart';

typedef CustomerInvite = ({String code,String link,int revision});

CustomerInvite? parseCustomerInvite(Object? value){
  if(value==null)return null;
  if(value is! Map||value.length!=3)throw const AuthFailure('invalid_response');
  final code=value['code'],link=value['link'],revision=value['revision'];
  if(code is! String||!RegExp(r'^[A-Z0-9][A-Z0-9_-]{2,47}$').hasMatch(code)||
     link is! String||link.length>320||revision is! int||revision<1){
    throw const AuthFailure('invalid_response');
  }
  final uri=Uri.tryParse(link);
  if(uri==null||uri.scheme!='https'||uri.host.isEmpty||
     CatalogImages.parseOrigin(uri.origin)==null||link!='${uri.origin}/npp/$code'){
    throw const AuthFailure('invalid_response');
  }
  return (code:code,link:link,revision:revision);
}

class CustomerInvitePanel extends StatefulWidget{
  const CustomerInvitePanel({super.key,required this.api,required this.token,required this.sessionError});
  final AuthApi api;
  final String token;
  final ValueChanged<AuthFailure> sessionError;
  @override
  State<CustomerInvitePanel> createState()=>_CustomerInvitePanelState();
}
class _CustomerInvitePanelState extends State<CustomerInvitePanel> with WidgetsBindingObserver{
  CustomerInvite? invite;
  Uint8List? qr;
  String? message;
  bool busy=false,foreground=true;
  int generation=0;
  Timer? timer;
  @override
  void initState(){
    super.initState();WidgetsBinding.instance.addObserver(this);
    unawaited(load());
  }
  @override
  void dispose(){timer?.cancel();WidgetsBinding.instance.removeObserver(this);super.dispose();}
  @override
  void didChangeAppLifecycleState(AppLifecycleState state){
    if(!mounted)return;
    foreground=state==AppLifecycleState.resumed;
    if(!foreground){
      timer?.cancel();generation++;
      setState((){invite=null;qr=null;busy=false;message=null;});
    }else{unawaited(load());}
  }
  Future<void> load({String? action})async{
    if(!foreground||busy)return;
    timer?.cancel();
    final request=++generation;
    setState((){busy=true;invite=null;qr=null;message=null;});
    bool current()=>mounted&&foreground&&request==generation;
    try{
      final reply=await widget.api.call('/api/v1/admin/customer-invite',token:widget.token);
      if(!current())return;
      if(!reply.data.containsKey('invite'))throw const AuthFailure('invalid_response');
      final next=parseCustomerInvite(reply.data['invite']);
      if(next==null){
        setState(()=>message='Mã nhà phân phối chưa kích hoạt hoặc không còn khả dụng.');
        return;
      }
      // Copy/share must revalidate instead of using a previously displayed code.
      if(action=='code'||action=='link'){
        await Clipboard.setData(ClipboardData(text:action=='code'?next.code:next.link));
        if(current())unawaited(tandoToast(context,'Đã sao chép.'));
      }else if(action=='share'){
        await utilityChannel.invokeMethod<void>('shareCustomerInvite',{'link':next.link});
      }
      if(!current())return;
      Uint8List? image;
      try{image=await utilityChannel.invokeMethod<Uint8List>('customerInviteQr',{'link':next.link});}
      catch(_){/* A native QR failure does not hide a freshly verified code/link. */}
      if(current())setState((){invite=next;qr=image;});
    }catch(e){
      if(current()){
        setState(()=>message=authMessage(e));
        if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);
      }
    }finally{
      if(current()){
        setState(()=>busy=false);
        // Never retain an old code after a failed refresh or suspension.
        timer=Timer(const Duration(seconds:15),()=>unawaited(load()));
      }
    }
  }
  @override
  Widget build(BuildContext context){
    final active=invite;
    return Scaffold(appBar:AppBar(title:const Text('Mời khách hàng'),actions:[
      IconButton(tooltip:'Tải lại',onPressed:busy?null:()=>unawaited(load()),icon:const Icon(Icons.refresh)),
    ]),body:ListView(padding:const EdgeInsets.all(16),children:[
      if(busy)const LinearProgressIndicator(),
      if(message!=null)Padding(padding:const EdgeInsets.symmetric(vertical:16),child:Text(message!)),
      if(active!=null)...[
        const Text('Mã nhà phân phối'),
        SelectableText(active.code,style:Theme.of(context).textTheme.headlineSmall),
        OutlinedButton.icon(onPressed:()=>unawaited(load(action:'code')),icon:const Icon(Icons.copy),label:const Text('Sao chép mã')),
        const SizedBox(height:12),
        const Text('Link mời khách hàng'),
        SelectableText(active.link),
        OutlinedButton.icon(onPressed:()=>unawaited(load(action:'link')),icon:const Icon(Icons.copy),label:const Text('Sao chép link')),
        const SizedBox(height:12),
        if(qr!=null)Center(child:Image.memory(qr!,width:240,height:240,filterQuality:FilterQuality.none,semanticLabel:'QR mời khách hàng'))
        else const Text('Không tạo được QR. Hãy dùng link hoặc tải lại.'),
        FilledButton.icon(onPressed:()=>unawaited(load(action:'share')),icon:const Icon(Icons.share_outlined),label:const Text('Chia sẻ link mời')),
        const Text('Khách hàng có thể nhập mã hoặc quét QR trong FBMN Order.'),
      ],
    ]));
  }
}
