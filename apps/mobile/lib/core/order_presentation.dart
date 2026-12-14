import 'catalog_panel.dart' show asText, row;
import 'customer_actions.dart' show hasGps;
import 'catalog_packs.dart';

// A null/absent identity means a legacy order. Do not replace a captured
// empty store name with a later profile name.
Map<String,dynamic> orderIdentity(Map<String,dynamic> order){
  final saved=order['customerIdentity'];
  if(saved is Map<String,dynamic>)return saved;
  final current=order['customer'];
  return current is Map<String,dynamic>?row(current):<String,dynamic>{};
}
String orderStoreName(Map<String,dynamic> order)=>asText(orderIdentity(order)['storeName']).trim();
String orderOwnerName(Map<String,dynamic> order)=>asText(orderIdentity(order)['name']).trim();
String orderCustomerTitle(Map<String,dynamic> order){
  final store=orderStoreName(order), owner=orderOwnerName(order);
  final recipient=asText(order['recipient']).trim();
  return store.isNotEmpty?store:owner.isNotEmpty?owner:recipient.isNotEmpty?recipient:'Khách hàng';
}

String? orderMapQuery(Map<String,dynamic> order,{bool includeGps=true}){
  if(includeGps&&hasGps(order))return '${order['latitude']},${order['longitude']}';
  final address=asText(order['address']).trim();
  // Direct-sale placeholder is not a physical location.
  return address.isEmpty||address=='Nhận trực tiếp'?null:address;
}
Uri? orderMapUri(Map<String,dynamic> order,{bool includeGps=true}){
  final query=orderMapQuery(order,includeGps:includeGps);
  return query==null?null:Uri.https('www.google.com','/maps/search/',{'api':'1','query':query});
}

/// Render the factor from the quote or receipt itself, not today's catalog.
String orderConversion(Object? quantity,Object? unit,Object? factor) {
  if(quantity is! int || quantity<1 || quantity>999 ||
    factor is! int || factor<1 || factor>1000000 ||
    unit is! String || !catalogPackUnits.contains(unit)){return '';}
  return '$quantity $unit × $factor = ${quantity*factor} sản phẩm';
}
String lineConversion(Map<String,dynamic> line)=>
  orderConversion(line['quantity'],line['unit'],line['unitsPerCarton']);
