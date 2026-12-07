import '../auth_contract.dart';
import 'auth_transport_unsupported.dart'
    if (dart.library.js_interop) 'auth_transport_web.dart' as browser;

SessionStore createBrowserStore() => browser.createBrowserSessionStore();
