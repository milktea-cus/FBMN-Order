import 'dart:async';
import 'package:flutter/material.dart';
import 'control_api.dart';
import 'registry_pages.dart';
import 'ui.dart';
import 'update_page.dart';

void main()=>runApp(ControlApp(client:HttpControlClient()));
class ControlApp extends StatefulWidget {
  const ControlApp({super.key,required this.client});
  final ControlClient client;
  @override State<ControlApp> createState()=>_ControlAppState();
}
class _ControlAppState extends State<ControlApp> with WidgetsBindingObserver {
  late final ControlSession session=ControlSession(widget.client);
  final navigator=GlobalKey<NavigatorState>();
  DateTime? background;
  @override void initState(){super.initState();WidgetsBinding.instance.addObserver(this);}
  @override void didChangeAppLifecycleState(AppLifecycleState state){
    if(state==AppLifecycleState.paused)background=DateTime.now();
    if(state==AppLifecycleState.resumed&&background!=null){
      final elapsed=DateTime.now().difference(background!);background=null;
      if(elapsed>const Duration(minutes:5)&&session.authenticated)unawaited(logout());
    }
  }
  void invalidated(){
    if(!session.authenticated&&mounted){
      navigator.currentState?.popUntil((route)=>route.isFirst);
      setState((){});
    }
  }
  Future<void> logout()async{
    final ending=session.signOut();invalidated();
    try{await ending;}catch(_){
      final c=navigator.currentContext;
      if(c!=null&&c.mounted){
        ScaffoldMessenger.maybeOf(c)?.showSnackBar(const SnackBar(content:Text('Đã xóa phiên trên thiết bị; chưa xác nhận thu hồi phía máy chủ.')));
      }
    }
  }
  @override void dispose(){WidgetsBinding.instance.removeObserver(this);session.clear();widget.client.close();super.dispose();}
  @override Widget build(BuildContext context)=>MaterialApp(
    navigatorKey:navigator,debugShowCheckedModeBanner:false,title:'FBMN Control',
    theme:ThemeData(useMaterial3:true,colorScheme:ColorScheme.fromSeed(seedColor:purple,surface:Colors.white),
      scaffoldBackgroundColor:const Color(0xfff4f0fb),appBarTheme:const AppBarTheme(backgroundColor:Color(0xfff4f0fb),foregroundColor:ink),
      inputDecorationTheme:InputDecorationTheme(filled:true,fillColor:Colors.white,border:OutlineInputBorder(borderRadius:BorderRadius.circular(16))),
      cardTheme:CardThemeData(color:Colors.white,elevation:0,shape:RoundedRectangleBorder(borderRadius:BorderRadius.circular(20)))),
    home:session.authenticated?RegistryHome(session:session,onInvalid:invalidated,onLogout:logout):
      SignInPage(session:session,onSuccess:(){if(mounted)setState((){});}));
}
class SignInPage extends StatefulWidget {
  const SignInPage({super.key,required this.session,required this.onSuccess});
  final ControlSession session;
  final VoidCallback onSuccess;
  @override State<SignInPage> createState()=>_SignInPageState();
}
class _SignInPageState extends State<SignInPage>{
  final address=TextEditingController(),password=TextEditingController();
  bool busy=false,hidden=true;
  String? error;
  Future<void> login()async{
    if(busy||address.text.trim().isEmpty||password.text.isEmpty)return;
    final secret=password.text;password.clear();
    setState((){busy=true;error=null;});
    try{await widget.session.signIn(address.text,secret);if(mounted)widget.onSuccess();}
    catch(e){if(mounted)setState(()=>error=failureMessage(e));}
    finally{if(mounted)setState(()=>busy=false);}
  }
  @override void dispose(){address.dispose();password.dispose();super.dispose();}
  @override Widget build(BuildContext context)=>Scaffold(body:SafeArea(child:Center(child:SingleChildScrollView(
    padding:const EdgeInsets.all(24),child:ConstrainedBox(constraints:const BoxConstraints(maxWidth:440),child:Column(children:[
      Image.asset('assets/branding/fbmn-transparent-logo.webp',height:88,fit:BoxFit.contain),
      const SizedBox(height:20),Text('FBMN Control',style:Theme.of(context).textTheme.headlineMedium?.copyWith(color:purple,fontWeight:FontWeight.bold)),
      const Text('Quản trị hệ thống nhà phân phối',textAlign:TextAlign.center),
      const SizedBox(height:24),Glass(child:Padding(padding:const EdgeInsets.all(20),child:Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
        TextField(controller:address,enabled:!busy,keyboardType:TextInputType.emailAddress,autocorrect:false,decoration:const InputDecoration(labelText:'Email Super Admin')),
        const SizedBox(height:12),TextField(controller:password,enabled:!busy,obscureText:hidden,enableSuggestions:false,autocorrect:false,
          onSubmitted:(_)=>login(),decoration:InputDecoration(labelText:'Mật khẩu',suffixIcon:IconButton(onPressed:()=>setState(()=>hidden=!hidden),icon:Icon(hidden?Icons.visibility:Icons.visibility_off)))),
        if(error!=null)Padding(padding:const EdgeInsets.only(top:12),child:Text(error!,style:TextStyle(color:Theme.of(context).colorScheme.error))),
        const SizedBox(height:20),FilledButton(onPressed:busy?null:login,child:Text(busy?'Đang xác thực…':'Đăng nhập')),
        const SizedBox(height:8),const Text('Chỉ tài khoản được cấp quyền. Không đăng ký công khai.',textAlign:TextAlign.center),
      ]))),const SizedBox(height:16),TextButton.icon(onPressed:()=>Navigator.of(context).push(MaterialPageRoute<void>(builder:(_)=>const UpdatePage())),icon:const Icon(Icons.system_update),label:const Text('Kiểm tra cập nhật')),
    ]))))));
}
