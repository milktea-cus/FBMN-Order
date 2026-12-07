import 'dart:js_interop';

@JS('tandoWatchAuthViewport')
external void _watch(JSFunction callback);
@JS('tandoUnwatchAuthViewport')
external void _unwatch(JSFunction callback);

void Function() watchAuthViewport(void Function(double, double) changed) {
  final callback = ((JSNumber top, JSNumber bottom) {
    changed(top.toDartDouble, bottom.toDartDouble);
  }).toJS;
  // An old or isolated development/test shell may not expose the bridge.
  try { _watch(callback); } catch (_) {}
  return () { try { _unwatch(callback); } catch (_) {} };
}
