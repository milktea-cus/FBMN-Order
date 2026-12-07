import 'dart:js_interop';

@JS('tandoOfflineRequest')
external JSPromise<JSString> _request(String op, String scope, String key, String? payload);

Future<String> offlineBridge(String op, String scope, String key, String? payload) async =>
    (await _request(op, scope, key, payload).toDart).toDart;
