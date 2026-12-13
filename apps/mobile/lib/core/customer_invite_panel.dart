import 'dart:async';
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

String parseInvitationNppName(Object? value){
  if(value is! String||value.isEmpty||value.length>100||value.trim()!=value||
      RegExp(r'[\x00-\x1f\x7f]').hasMatch(value)){
    throw const AuthFailure('invalid_response');
  }
  return value;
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
  String? message,nppName;
  bool busy=false,foreground=true,expanded=false;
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
      setState((){invite=null;qr=null;busy=false;message=null;nppName=null;expanded=false;});
    }else{unawaited(load());}
  }
  Future<void> load({String? action})async{
    if(!foreground||busy)return;
    timer?.cancel();
    final request=++generation;
    setState((){busy=true;invite=null;qr=null;message=null;nppName=null;});
    bool current()=>mounted&&foreground&&request==generation;
    try{
      final reply=await widget.api.call('/api/v1/admin/customer-invite',token:widget.token);
      if(!current())return;
      if(!reply.data.containsKey('invite'))throw const AuthFailure('invalid_response');
      final next=parseCustomerInvite(reply.data['invite']);
      final name=reply.data.containsKey('nppName')?parseInvitationNppName(reply.data['nppName']):null;
      if(next==null){
        setState((){expanded=false;message='Mã nhà phân phối chưa kích hoạt hoặc không còn khả dụng.';});
        return;
      }
      // Copy/share must revalidate instead of using a previously displayed code.
      if(action=='code'||action=='link'){
        await Clipboard.setData(ClipboardData(text:action=='code'?next.code:next.link));
        if(mounted&&current())unawaited(tandoToast(context,'Đã sao chép.'));
      }else if(action=='share'){
        await utilityChannel.invokeMethod<void>('shareCustomerInvite',{'link':next.link});
      }else if(action=='saveQr'||action=='shareQr'||action=='printQr'){
        if(name==null){
          // Older compatible Order releases do not provide a verified name.
          // Never manufacture a distributor name on a printable invitation.
          setState(()=>message='Máy chủ chưa hỗ trợ xuất ảnh QR có tên NPP.');
        }else{
          await utilityChannel.invokeMethod<void>('exportCustomerInvite', {
            'link':next.link,'nppName':name,'action':action,
          });
        }
      }
      if(!current())return;
      Uint8List? image;
      try{image=await utilityChannel.invokeMethod<Uint8List>('customerInviteQr',{'link':next.link});}
      catch(_){/* A native QR failure does not hide a freshly verified code/link. */}
      if(current()){
        setState((){
          invite=next;qr=image;nppName=name;
          if(image==null){
            expanded=false;
          }else if(action=='expand'){
            expanded=true;
          }
        });
      }
    }catch(e){
      if(current()){
        setState((){expanded=false;message=e is PlatformException?'Không thể xuất hoặc chia sẻ ảnh QR. Vui lòng thử lại.':authMessage(e);});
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
    final theme=Theme.of(context);
    if(expanded){
      // Keep the enlarged QR on this same lifecycle-fenced page. A failed
      // refresh, pause or app suspension cannot leave an old modal QR visible.
      return Scaffold(
        appBar:AppBar(title:const Text('QR mời khách hàng'),leading:IconButton(
          tooltip:'Thu nhỏ',icon:const Icon(Icons.close),onPressed:()=>setState(()=>expanded=false))),
        body:SafeArea(child:Center(child:SingleChildScrollView(padding:const EdgeInsets.all(16),child:Column(
          mainAxisSize:MainAxisSize.min,children:[
            if(busy)const CircularProgressIndicator(),
            if(active!=null&&qr!=null)...[
              if(nppName!=null)Text(nppName!,style:theme.textTheme.titleLarge,textAlign:TextAlign.center),
              const SizedBox(height:16),
              ConstrainedBox(constraints:const BoxConstraints(maxWidth:560),child:AspectRatio(
                aspectRatio:1,child:ColoredBox(color:Colors.white,child:Image.memory(qr!,
                  filterQuality:FilterQuality.none,semanticLabel:'QR mời khách hàng')))),
              const SizedBox(height:16),
              Text(active.code,style:theme.textTheme.headlineSmall),
              const Text('Mở FBMN Order và quét mã',textAlign:TextAlign.center),
            ],
          ],
        )))),
      );
    }
    return Scaffold(appBar:AppBar(title:const Text('Mời khách hàng'),actions:[
      IconButton(tooltip:'Tải lại',onPressed:busy?null:()=>unawaited(load()),icon:const Icon(Icons.refresh)),
    ]),body:ListView(padding:const EdgeInsets.all(16),children:[
      if(busy)const LinearProgressIndicator(),
      if(message!=null)Padding(padding:const EdgeInsets.symmetric(vertical:16),child:Text(message!)),
      if(active!=null)...[
        if(nppName!=null)Text(nppName!,style:theme.textTheme.titleLarge),
        const SizedBox(height:6),
        const Row(children:[
          Icon(Icons.check_circle_outline,color:Colors.green,size:18),
          SizedBox(width:6),
          Text('Mã đang hoạt động'),
        ]),
        const SizedBox(height:16),
        const Text('Mã nhà phân phối'),
        Text(active.code,style:theme.textTheme.headlineSmall),
        OutlinedButton.icon(onPressed:()=>unawaited(load(action:'code')),icon:const Icon(Icons.copy),label:const Text('Sao chép mã')),
        const SizedBox(height:12),
        const Text('Link mời khách hàng'),
        Text(active.link),
        OutlinedButton.icon(onPressed:()=>unawaited(load(action:'link')),icon:const Icon(Icons.copy),label:const Text('Sao chép link')),
        OutlinedButton.icon(onPressed:()=>unawaited(load(action:'share')),icon:const Icon(Icons.share_outlined),label:const Text('Chia sẻ link mời')),
        const SizedBox(height:16),
        if(qr!=null)...[
          Center(child:InkWell(onTap:()=>unawaited(load(action:'expand')),child:Image.memory(qr!,
            width:256,height:256,filterQuality:FilterQuality.none,semanticLabel:'QR mời khách hàng'))),
          TextButton.icon(onPressed:()=>unawaited(load(action:'expand')),icon:const Icon(Icons.fullscreen),label:const Text('Phóng to QR')),
        ]else const Text('Không tạo được QR. Hãy dùng link hoặc tải lại.'),
        FilledButton.icon(key:const Key('save-invite-qr'),onPressed:nppName==null?null:()=>unawaited(load(action:'saveQr')),icon:const Icon(Icons.download_outlined),label:const Text('Lưu ảnh QR (PNG)')),
        FilledButton.tonalIcon(onPressed:nppName==null?null:()=>unawaited(load(action:'shareQr')),icon:const Icon(Icons.share_outlined),label:const Text('Chia sẻ ảnh QR')),
        OutlinedButton.icon(onPressed:nppName==null?null:()=>unawaited(load(action:'printQr')),icon:const Icon(Icons.print_outlined),label:const Text('Xuất PDF để in')),
        if(nppName==null)const Text('Máy chủ chưa hỗ trợ xuất ảnh QR có tên NPP. Vẫn có thể dùng mã và chia sẻ link.'),
        const Text('Ảnh và PDF được lưu vào thư mục Tải xuống trên Android 10 trở lên; Android cũ lưu trong thư mục tải xuống riêng của FBMN Sales.'),
        const SizedBox(height:12),
        const Text('Dùng chung mã này cho mọi khách hàng của NPP. Mã chỉ thay đổi khi FBMN Control đổi hoặc thu hồi.'),
        const Text('Khách hàng có thể nhập mã hoặc quét QR trong FBMN Order.'),
      ],
    ]));
  }
}
