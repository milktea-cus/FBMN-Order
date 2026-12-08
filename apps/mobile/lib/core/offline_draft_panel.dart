import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'ui_feedback.dart';

/// A separate draft, never a cart or queued checkout. Transfer requires an
/// explicit user action and a fresh online cart revision.
class OfflineDraftPanel extends StatefulWidget {
  const OfflineDraftPanel({super.key,required this.manager,required this.token,
    required this.sessionError,required this.readOnlineCart,required this.apply});
  final SessionManager manager;
  final String token;
  final ValueChanged<AuthFailure> sessionError;
  final Future<Map<String,dynamic>> Function() readOnlineCart;
  final Future<void> Function(Map<String,dynamic> cart,List<Map<String,Object?>> items) apply;
  @override
  State<OfflineDraftPanel> createState()=>_OfflineDraftPanelState();
}
class _OfflineDraftPanelState extends State<OfflineDraftPanel>{
  // Retain the scope's store even if a permission change disposes this route
  // before the online transfer finishes. Cleanup must not read a dead widget.
  late final CustomerOffline store;
  DraftSnapshot draft=DraftSnapshot.empty;
  bool busy=true;
  String? error;
  // Once online accepts a revision, never offer to submit that same revision
  // again from this panel. Retrying cleanup is a local-only operation.
  DraftSnapshot? transferred;
  @override
  void initState(){super.initState();store=widget.manager.offline!;load();}
  void fail(Object e){
    if(!mounted)return;
    setState(()=>error=authMessage(e));
    if(e is AuthFailure&&e.invalidSession)widget.sessionError(e);
  }
  Future<void> load()async{
    setState((){busy=true;error=null;});
    try{
      await widget.manager.credential(widget.token);
      final value=await store.readDraft();
      if(mounted)setState(()=>draft=value);
    }catch(e){fail(e);}
    finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> edit(int index,int quantity)async{
    if(busy||transferred!=null||draft.claimed||index>=draft.items.length)return;
    final next=draft.items.map((x)=>Map<String,dynamic>.of(x)).toList();
    if(quantity==0){next.removeAt(index);}else{next[index]['quantity']=quantity;}
    setState((){busy=true;error=null;});
    try{
      await widget.manager.credential(widget.token);
      final value=await store.replaceDraft(draft,next);
      if(mounted)setState(()=>draft=value);
    }catch(e){fail(e);}
    finally{if(mounted)setState(()=>busy=false);}
  }
  Future<void> transfer()async{
    if(busy||transferred!=null||draft.claimed||store.memoryOnly||draft.items.isEmpty)return;
    final selected=draft;
    final confirmed=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
      title:const Text('Thay giỏ hàng online?'),
      content:const Text('Các mặt hàng trong giỏ hiện tại sẽ được thay bằng nháp. Máy chủ kiểm tra sản phẩm, số lượng, giá và quy cách mới. Chưa tạo đơn hàng.'),
      actions:[TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Hủy')),
        FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Xác nhận'))]));
    if(!mounted||confirmed!=true||busy)return;
    final manager=widget.manager, token=widget.token;
    final readOnlineCart=widget.readOnlineCart, apply=widget.apply;
    setState((){busy=true;error=null;});
    DraftSnapshot? activeClaim;
    try{
      await manager.credential(token);
      if(!mounted)return;
      // Read the current server cart BEFORE claiming. A failed/offline GET
      // leaves the draft editable. The subsequent PUT uses exactly this
      // revision; server CAS rejects intervening online cart changes.
      final online=await readOnlineCart();
      if(!mounted)return;
      final claimed=await store.claimDraft(selected);
      activeClaim=claimed;
      if(!mounted){
        // No PUT has been dispatched; the exact claim is safe to release.
        await store.releaseDraft(claimed);
        return;
      }
      setState(()=>draft=claimed);
      try{
        await apply(online,[for(final x in claimed.items){
          'productId':x['productId'],'variantId':x['variantId'],'quantity':x['quantity']}]);
      }on AuthFailure catch(e){
        // Only a proven pre-dispatch rejection or explicit non-commit
        // permits unlocking the exact claim and preserving every draft item.
        if(draftTransferRejected(e)){
          try{
            final released=await store.releaseDraft(claimed);
            if(mounted)setState(()=>draft=released);
          }catch(_){
            if(mounted){
              setState(()=>error='Chuyển giỏ chưa được thực hiện: ${authMessage(e)} Chưa mở khóa được nháp. Tải lại hoặc kiểm tra giỏ online.');
            }
            return;
          }
        }
        rethrow;
      }
      if(!mounted){
        // Acknowledged PUT: attempt exact durable cleanup even without a view.
        // Failure leaves the existing claimed draft available for reconciliation.
        await store.clearTransferredDraft(claimed);
        return;
      }
      setState(()=>transferred=claimed);
      await finishCleanup();
    }catch(e){
      fail(e);
      if(mounted&&draft.claimed){
        setState(()=>error='Chưa xác nhận được kết quả chuyển giỏ. Nháp đã khóa, không gửi lại. Kiểm tra giỏ online trước khi xóa nháp.');
      }else if(mounted&&offlineUnavailable(e)){
        setState(()=>error='Chưa kết nối được giỏ online. Nháp vẫn giữ nguyên.');
      }
    }finally{
      if(activeClaim!=null){
        await store.finishDraftTransfer(activeClaim);
      }
      if(mounted)setState(()=>busy=false);
    }
  }
  Future<void> finishCleanup()async{
    final selected=transferred;
    if(selected==null)return;
    setState((){busy=true;error=null;});
    try{
      final confirmed=await store.clearTransferredDraft(selected);
      if(!mounted)return;
      if(!confirmed){
        setState((){
          draft=DraftSnapshot.empty;
          error='Giỏ online đã cập nhật. Chỉ xóa được nháp RAM; bản lưu IndexedDB có thể còn. Kiểm tra giỏ và nháp trước khi chuyển lại.';
        });
        return;
      }
      setState((){busy=false;draft=DraftSnapshot.empty;transferred=null;});
      tandoToast(context,'Đã chuyển nháp. Kiểm tra giá và quy cách trong giỏ trước khi đặt.');
      Navigator.pop(context);
    }catch(_){
      if(mounted){
        setState(()=>error='Giỏ online đã cập nhật, nhưng nháp đã thay đổi hoặc chưa xóa được. Không gửi lại. Thử xóa nháp hoặc quay về kiểm tra giỏ.');
      }
    }finally{if(mounted)setState(()=>busy=false);}
  }

  Future<void> discardClaimed()async{
    final selected=draft;
    if(busy||!selected.claimed||store.memoryOnly)return;
    final confirmed=await showDialog<bool>(context:context,builder:(ctx)=>AlertDialog(
      title:const Text('Xóa nháp đã khóa?'),
      content:const Text('Chỉ xóa bản nháp trên thiết bị sau khi lượt chuyển đang chạy kết thúc. Hãy kiểm tra giỏ online trước; xóa nháp không hủy yêu cầu đã gửi.'),
      actions:[TextButton(onPressed:()=>Navigator.pop(ctx,false),child:const Text('Hủy')),
        FilledButton(onPressed:()=>Navigator.pop(ctx,true),child:const Text('Xóa nháp'))]));
    if(!mounted||confirmed!=true||busy)return;
    setState((){busy=true;error=null;});
    try{
      await widget.manager.credential(widget.token);
      await store.discardClaimedDraft(selected);
      if(mounted)setState(()=>draft=DraftSnapshot.empty);
    }catch(e){fail(e);}
    finally{if(mounted)setState(()=>busy=false);}
  }

  @override
  Widget build(BuildContext context)=>PopScope(canPop:!busy,child:Scaffold(
    appBar:AppBar(title:const Text('Giỏ nháp offline')),
    body:ListView(padding:const EdgeInsets.all(16),children:[
      Text(store.memoryOnly?'Bộ nhớ RAM tạm thời; nháp có thể mất khi đóng trang.'
        :'Nháp lưu trên thiết bị tối đa 7 ngày, xóa khi đăng xuất. Không phải đơn hàng.'),
      const SizedBox(height:8),
      if(busy)const LinearProgressIndicator(),
      if(error!=null)Text(error!,style:TextStyle(color:Theme.of(context).colorScheme.error)),
      if(transferred==null)TextButton.icon(onPressed:busy?null:load,icon:const Icon(Icons.refresh),label:const Text('Tải lại nháp')),
      if(store.memoryOnly&&draft.items.isNotEmpty)
        const Text('Nháp RAM không thể khóa giữa các tab. Khi có mạng, hãy thêm sản phẩm trực tiếp vào giỏ online.'),
      if(draft.claimed&&transferred==null)...[
        const Text('Nháp đang khóa chuyển giỏ hoặc chưa rõ kết quả. Không gửi lại; kiểm tra giỏ online trước khi xóa.'),
        OutlinedButton(onPressed:busy||store.memoryOnly?null:discardClaimed,child:const Text('Xóa nháp đã khóa')),
        FilledButton(onPressed:busy?null:()=>Navigator.pop(context),child:const Text('Về giỏ online')),
      ],
      if(transferred!=null)...[
        OutlinedButton(onPressed:busy||store.memoryOnly?null:finishCleanup,child:const Text('Thử xóa nháp đã chuyển')),
        FilledButton(onPressed:busy?null:()=>Navigator.pop(context),child:const Text('Về giỏ online')),
      ],
      if(!busy&&draft.items.isEmpty)const Text('Chưa có mặt hàng nháp. Chọn Lưu nháp trong Sản phẩm.'),
      for(var i=0;i<draft.items.length;i++)Card(child:Padding(padding:const EdgeInsets.all(12),child:Column(
        crossAxisAlignment:CrossAxisAlignment.start,children:[
          Text(draft.items[i]['name'] as String,style:Theme.of(context).textTheme.titleMedium),
          if((draft.items[i]['variantName'] as String).isNotEmpty)Text(draft.items[i]['variantName'] as String),
          Row(children:[
            IconButton(tooltip:'Giảm nháp',onPressed:busy||transferred!=null||draft.claimed||(draft.items[i]['quantity'] as int)<=1?null:()=>edit(i,(draft.items[i]['quantity'] as int)-1),icon:const Icon(Icons.remove_circle_outline)),
            Text('${draft.items[i]['quantity']}'),
            IconButton(tooltip:'Tăng nháp',onPressed:busy||transferred!=null||draft.claimed||(draft.items[i]['quantity'] as int)>=999?null:()=>edit(i,(draft.items[i]['quantity'] as int)+1),icon:const Icon(Icons.add_circle_outline)),
            const Spacer(),IconButton(tooltip:'Xóa nháp',onPressed:busy||transferred!=null||draft.claimed?null:()=>edit(i,0),icon:const Icon(Icons.delete_outline)),
          ]),
        ]))),
      if(transferred==null&&!draft.claimed&&draft.items.isNotEmpty)FilledButton(onPressed:busy||store.memoryOnly?null:transfer,child:const Text('Chuyển nháp vào giỏ online')),
    ])));
}
