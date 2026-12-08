import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter/material.dart';
import 'core/app.dart';
import 'core/npp_customer.dart';

void main() => runApp(kIsWeb?const TandoApp(channel:AppChannel.customer):const NppCustomerApp());
