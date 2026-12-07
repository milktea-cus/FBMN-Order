import 'package:flutter/material.dart';

/// Keep related fields together without squeezing inputs at accessibility
/// text sizes or on a very narrow phone. The order of focus stays unchanged.
class CompactPair extends StatelessWidget {
  const CompactPair({super.key,required this.first,required this.second,this.firstFlex=1,this.secondFlex=1,
    this.crossAxisAlignment=CrossAxisAlignment.start});
  final Widget first,second;
  final int firstFlex,secondFlex;
  final CrossAxisAlignment crossAxisAlignment;
  @override
  Widget build(BuildContext context)=>LayoutBuilder(builder:(context,constraints){
    final scale=MediaQuery.textScalerOf(context).scale(14)/14;
    if(constraints.maxWidth<260*scale){
      return Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[first,const SizedBox(height:12),second]);
    }
    return Row(crossAxisAlignment:crossAxisAlignment,children:[
      Expanded(flex:firstFlex,child:first),const SizedBox(width:10),Expanded(flex:secondFlex,child:second),
    ]);
  });
}

/// Labeled preview; missing values remain distinguishable from actual data.
class SummaryField extends StatelessWidget {
  const SummaryField({super.key,required this.label,required this.value,this.maxLines});
  final String label,value;
  final int? maxLines;
  @override
  Widget build(BuildContext context){
    final theme=Theme.of(context);
    final missing=value.trim().isEmpty;
    return Padding(padding:const EdgeInsets.only(bottom:6),child:Column(
      crossAxisAlignment:CrossAxisAlignment.start,mainAxisSize:MainAxisSize.min,children:[
        Text(label,style:theme.textTheme.labelMedium?.copyWith(color:theme.colorScheme.onSurfaceVariant)),
        const SizedBox(height:2),
        Text(missing?'Chưa cập nhật':value,style:theme.textTheme.bodyMedium?.copyWith(
          color:missing?theme.colorScheme.onSurfaceVariant:theme.colorScheme.onSurface),
          maxLines:maxLines,overflow:maxLines==null?TextOverflow.visible:TextOverflow.ellipsis),
      ],
    ));
  }
}

class SummaryCard extends StatelessWidget {
  const SummaryCard({super.key,required this.title,required this.icon,required this.children,this.action});
  final String title;
  final IconData icon;
  final List<Widget> children;
  final Widget? action;
  @override
  Widget build(BuildContext context)=>Card(
    margin:const EdgeInsets.only(bottom:10),child:Padding(
      padding:const EdgeInsets.fromLTRB(12,8,12,10),child:Column(
        crossAxisAlignment:CrossAxisAlignment.stretch,mainAxisSize:MainAxisSize.min,children:[
          Row(children:[
            Icon(icon,size:20,color:Theme.of(context).colorScheme.primary),
            const SizedBox(width:8),
            Expanded(child:Text(title,style:Theme.of(context).textTheme.titleSmall?.copyWith(fontWeight:FontWeight.w600))),
            if(action!=null)action!,
          ]),
          const SizedBox(height:6),
          ...children,
        ],
      ),
    ),
  );
}

/// A short label on narrow phones, with the complete action in semantics and
/// tooltip. Three equal-width actions never compete for a fourth position.
class CompactCatalogActions extends StatelessWidget {
  const CompactCatalogActions({super.key,this.addProduct,this.addGroup,this.importPrices});
  final VoidCallback? addProduct,addGroup,importPrices;
  Widget _action(String label,String description,IconData icon,VoidCallback? tap,bool primary){
    final style=ButtonStyle(
      minimumSize:const WidgetStatePropertyAll(Size(0,48)),
      padding:const WidgetStatePropertyAll(EdgeInsets.symmetric(horizontal:4,vertical:8)),
      tapTargetSize:MaterialTapTargetSize.padded,
    );
    final content=Wrap(alignment:WrapAlignment.center,crossAxisAlignment:WrapCrossAlignment.center,spacing:3,children:[
      Icon(icon,size:16),Text(label,textAlign:TextAlign.center),
    ]);
    return Expanded(child:Tooltip(message:description,child:Semantics(label:description,button:true,
      child:primary?FilledButton(style:style,onPressed:tap,child:content):
        OutlinedButton(style:style,onPressed:tap,child:content))));
  }
  @override
  Widget build(BuildContext context)=>Row(crossAxisAlignment:CrossAxisAlignment.center,children:[
    _action('Thêm SP','Thêm sản phẩm',Icons.add,addProduct,true),
    const SizedBox(width:6),
    _action('Thêm DM','Thêm danh mục',Icons.create_new_folder_outlined,addGroup,false),
    const SizedBox(width:6),
    _action('Nhập file','Nhập file giá',Icons.upload_file,importPrices,false),
  ]);
}
