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

/// Compact visible surface, with a full 48 dp touch target and a named action.
class CompactAdminAction extends StatelessWidget {
  const CompactAdminAction({super.key,required this.label,required this.icon,
    required this.onPressed,this.primary=false,this.active=false});
  final String label;
  final IconData icon;
  final VoidCallback? onPressed;
  final bool primary,active;
  @override
  Widget build(BuildContext context) {
    final scheme=Theme.of(context).colorScheme;
    final filled=primary&&onPressed!=null;
    return SizedBox.square(dimension:48,child:IconButton(
      tooltip:label,onPressed:onPressed,padding:EdgeInsets.zero,
      icon:Container(width:38,height:38,alignment:Alignment.center,
        decoration:BoxDecoration(borderRadius:BorderRadius.circular(10),
          color:filled?scheme.primary:active?scheme.primaryContainer:scheme.surfaceContainerHighest),
        child:Icon(icon,size:21,color:onPressed==null?scheme.onSurface.withValues(alpha:.38):
          filled?scheme.onPrimary:active?scheme.onPrimaryContainer:scheme.onSurfaceVariant)),
    ));
  }
}

/// Only the toolbar is fixed above the scrolling data. Extremely narrow or
/// large-text layouts may give search its own row rather than squeeze it.
class CompactAdminToolbar extends StatelessWidget {
  const CompactAdminToolbar({super.key,required this.search,required this.actions});
  final Widget search;
  final List<Widget> actions;
  @override
  Widget build(BuildContext context)=>LayoutBuilder(builder:(context,constraints){
    final actionWidth=actions.length*52.0;
    final scale=MediaQuery.textScalerOf(context).scale(14)/14;
    final buttons=<Widget>[for(final action in actions)Padding(
      padding:const EdgeInsets.only(left:4),child:action)];
    if(constraints.maxWidth-actionWidth<100||scale>2){
      return Column(crossAxisAlignment:CrossAxisAlignment.stretch,children:[
        search,Row(mainAxisAlignment:MainAxisAlignment.end,children:buttons),
      ]);
    }
    return Row(children:[Expanded(child:search),...buttons]);
  });
}

class CompactFilterSummary extends StatelessWidget {
  const CompactFilterSummary({super.key,required this.label,required this.onClear});
  final String label;
  final VoidCallback? onClear;
  @override
  Widget build(BuildContext context)=>Row(children:[
    const Icon(Icons.filter_alt_outlined,size:16),
    const SizedBox(width:6),
    Expanded(child:Tooltip(message:label,child:Text(label,maxLines:1,
      overflow:TextOverflow.ellipsis,style:Theme.of(context).textTheme.bodySmall))),
    IconButton(tooltip:'Xóa bộ lọc',onPressed:onClear,icon:const Icon(Icons.close,size:18)),
  ]);
}

/// Draft filter controls live in the sheet, not in the scrolling results.
class CompactFilterSheet extends StatelessWidget {
  const CompactFilterSheet({super.key,required this.title,required this.child,
    required this.onReset,required this.onApply});
  final String title;
  final Widget child;
  final VoidCallback onReset,onApply;
  @override
  Widget build(BuildContext context)=>SafeArea(top:false,child:SingleChildScrollView(
    padding:EdgeInsets.fromLTRB(16,8,16,16+MediaQuery.viewInsetsOf(context).bottom),
    child:Column(mainAxisSize:MainAxisSize.min,crossAxisAlignment:CrossAxisAlignment.stretch,children:[
      Row(children:[
        Expanded(child:Text(title,style:Theme.of(context).textTheme.titleLarge)),
        IconButton(tooltip:'Đóng bộ lọc',onPressed:()=>Navigator.pop(context),icon:const Icon(Icons.close)),
      ]),
      const SizedBox(height:12),
      child,
      const SizedBox(height:16),
      OverflowBar(alignment:MainAxisAlignment.end,spacing:8,overflowSpacing:8,children:[
        OutlinedButton(onPressed:onReset,child:const Text('Đặt lại')),
        FilledButton(onPressed:onApply,child:const Text('Áp dụng')),
      ]),
    ]),
  ));
}
