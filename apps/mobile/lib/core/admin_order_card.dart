import 'package:flutter/material.dart';
import 'catalog_panel.dart' show asText, money;
import 'customer_actions.dart' show contactNumber;
import 'order_presentation.dart';
import 'ordering_panel.dart' show OrderCodeLabel, orderStatus, orderStatusPalette;

/// Both actions have the same 34dp artwork, centered in 48dp touch targets.
class AdminOrderAction extends StatelessWidget{
  const AdminOrderAction({super.key,required this.zalo,required this.onPressed});
  final bool zalo;
  final VoidCallback? onPressed;
  @override
  Widget build(BuildContext context)=>SizedBox.square(dimension:48,child:IconButton(
    tooltip:zalo?'Zalo khách':'Xuất đơn',
    padding:EdgeInsets.zero,
    onPressed:onPressed,
    icon:Opacity(opacity:onPressed==null?0.45:1,
      child:Container(width:34,height:34,alignment:Alignment.center,
        decoration:BoxDecoration(color:const Color(0xff151515),borderRadius:BorderRadius.circular(10)),
        child:zalo?Container(width:26,height:26,alignment:Alignment.center,
          decoration:BoxDecoration(color:const Color(0xff0068ff),borderRadius:BorderRadius.circular(8)),
          child:const Text('Zalo',textScaler:TextScaler.noScaling,style:TextStyle(
            color:Colors.white,fontSize:9,fontWeight:FontWeight.w800,letterSpacing:-0.4))):
          const Icon(Icons.ios_share,color:Colors.white,size:19),
      )),
  ));
}

String _shortTime(Object? value){
  final time=DateTime.tryParse(asText(value));
  if(time==null)return asText(value);
  final t=time.toUtc().add(const Duration(hours:7));
  String two(int n)=>n.toString().padLeft(2,'0');
  return '${two(t.day)}/${two(t.month)} ${two(t.hour)}:${two(t.minute)}';
}

class AdminOrderCard extends StatelessWidget{
  const AdminOrderCard({super.key,required this.order,required this.onOpen,required this.onExport,this.onZalo});
  final Map<String,dynamic> order;
  final VoidCallback? onOpen,onExport,onZalo;
  @override
  Widget build(BuildContext context){
    final theme=Theme.of(context);
    final title=orderCustomerTitle(order);
    final owner=orderOwnerName(order);
    final recipient=asText(order['recipient']).trim();
    final contact=[if(owner.isNotEmpty&&owner!=title)owner
      else if(recipient.isNotEmpty&&recipient!=title)recipient,
      if(asText(order['phone']).trim().isNotEmpty)asText(order['phone']).trim()].join(' · ');
    final customer=order['customer'];
    final hasZalo=customer is Map&&contactNumber(customer['zalo'])!=null;
    final (statusBackground,statusForeground)=orderStatusPalette(order['status']);
    final statusColor=theme.brightness==Brightness.dark?statusBackground:statusForeground;
    final secondary=theme.textTheme.bodySmall?.copyWith(color:theme.colorScheme.onSurfaceVariant);
    final price=Text(money(order['totalVnd']),key:const ValueKey('admin-order-total'),
      style:theme.textTheme.titleMedium?.copyWith(fontSize:17,fontWeight:FontWeight.w800),
      textAlign:TextAlign.right);
    return Card(child:InkWell(onTap:onOpen,borderRadius:BorderRadius.circular(12),
      child:Padding(padding:const EdgeInsets.fromLTRB(12,12,8,4),child:LayoutBuilder(
        builder:(context,limits){
          final narrow=limits.maxWidth<300&&MediaQuery.textScalerOf(context).scale(14)>20;
          final name=Text(title,key:const ValueKey('admin-order-title'),
            style:theme.textTheme.titleSmall?.copyWith(fontSize:16,fontWeight:FontWeight.w700),
            maxLines:2,overflow:TextOverflow.ellipsis);
          final meta=DefaultTextStyle(style:secondary??const TextStyle(fontSize:12),child:Wrap(
            spacing:5,runSpacing:2,crossAxisAlignment:WrapCrossAlignment.center,children:[
              ConstrainedBox(constraints:BoxConstraints(maxWidth:narrow?limits.maxWidth:limits.maxWidth*0.47),
                child:OrderCodeLabel(order['code'])),
              Text('· ${_shortTime(order['createdAt'])}'),
            ]));
          final status=Text(orderStatus(order['status']),textAlign:TextAlign.right,
            style:theme.textTheme.labelMedium?.copyWith(color:statusColor,fontWeight:FontWeight.w700));
          return Column(crossAxisAlignment:CrossAxisAlignment.stretch,mainAxisSize:MainAxisSize.min,children:[
            if(narrow)...[name,Align(alignment:Alignment.centerRight,child:price)]
            else Row(crossAxisAlignment:CrossAxisAlignment.start,children:[
              Expanded(flex:5,child:name),const SizedBox(width:8),
              Flexible(flex:4,child:Align(alignment:Alignment.topRight,
                child:Padding(padding:const EdgeInsets.only(right:7),child:FittedBox(fit:BoxFit.scaleDown,alignment:Alignment.centerRight,child:price)))),
            ]),
            const SizedBox(height:4),
            if(narrow)...[meta,Align(alignment:Alignment.centerRight,child:status)]
            else Row(crossAxisAlignment:CrossAxisAlignment.center,children:[
              Expanded(flex:2,child:meta),const SizedBox(width:6),
              Flexible(child:Padding(padding:const EdgeInsets.only(right:7),child:status)),
            ]),
            Row(crossAxisAlignment:CrossAxisAlignment.center,children:[
              Expanded(child:Text(contact,style:secondary,maxLines:2,overflow:TextOverflow.ellipsis)),
              if(hasZalo)AdminOrderAction(zalo:true,onPressed:onZalo),
              AdminOrderAction(zalo:false,onPressed:onExport),
            ]),
          ]);
        },
      )),
    ));
  }
}
