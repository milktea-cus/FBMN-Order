import 'dart:async';
import 'package:flutter/material.dart';
import 'auth_api.dart';

/// Mount each page only on first visit. Switching keeps controllers, results,
/// scroll position and drafts; hidden pages do not tick or take focus.
class LazyPageStack extends StatefulWidget{
  const LazyPageStack({super.key,required this.index,required this.pages});
  final int index;
  final List<Widget> pages;
  @override
  State<LazyPageStack> createState()=>_LazyPageStackState();
}
class _LazyPageStackState extends State<LazyPageStack>{
  final visited=<int>{};
  @override
  Widget build(BuildContext context){
    visited.add(widget.index);
    return IndexedStack(index:widget.index,children:[
      for(var i=0;i<widget.pages.length;i++)
        visited.contains(i)?TickerMode(enabled:i==widget.index,child:ExcludeFocus(excluding:i!=widget.index,child:widget.pages[i])):
          const SizedBox.shrink(),
    ]);
  }
}
class RetainedTabs extends StatefulWidget{
  const RetainedTabs({super.key,required this.labels,required this.pages,this.selectFirstSerial=0});
  final int selectFirstSerial;
  final List<String> labels;
  final List<Widget> pages;
  @override
  State<RetainedTabs> createState()=>_RetainedTabsState();
}
class _RetainedTabsState extends State<RetainedTabs> with SingleTickerProviderStateMixin{
  late final controller=TabController(length:widget.labels.length,vsync:this,animationDuration:Duration.zero);
  int selected=0;
  @override
  void didUpdateWidget(covariant RetainedTabs oldWidget){
    super.didUpdateWidget(oldWidget);
    if(oldWidget.selectFirstSerial!=widget.selectFirstSerial){
      selected=0;
      controller.index=0;
    }
  }
  @override
  void dispose(){controller.dispose();super.dispose();}
  @override
  Widget build(BuildContext context)=>Column(children:[
    Material(color:Theme.of(context).scaffoldBackgroundColor,child:TabBar(controller:controller,
      tabs:[for(final label in widget.labels)Tab(text:label)],
      onTap:(index){if(index!=selected)setState(()=>selected=index);})),
    Expanded(child:LazyPageStack(index:selected,pages:widget.pages)),
  ]);
}


/// A retained page checks only on re-entry/resume or a relevant invalidation.
/// A still-fresh page does not reset its filter, pagination, scroll or draft.
/// No polling timer is created for hidden pages.
mixin RetainedReads<T extends StatefulWidget> on State<T> {
  AuthApi get retainedApi;
  Set<ReadDomain> get retainedDomains;
  Duration get retainedTtl;
  bool get retainedBusy;
  Future<void> reloadRetained();

  bool _visible = false, _started = false, _scheduled = false, _pending = false;
  StreamSubscription<Set<ReadDomain>>? _changes;
  AppLifecycleListener? _lifecycle;
  Duration? _loadedAt;
  Map<ReadDomain,int> _revisions = {};
  Map<ReadDomain,int> _startedRevisions = {};
  Map<ReadDomain,int> _expiryRevisions = {};
  Map<ReadDomain,int> _startedExpiryRevisions = {};
  Duration? _startedAt;

  bool get retainedVisible => _visible;

  bool get _stale {
    final api = retainedApi;
    if (api is! SessionManager) return false;
    final at = _loadedAt;
    return at == null || api.readTime - at >= retainedTtl ||
      retainedDomains.any((domain) => _revisions[domain] != api.readRevision(domain) ||
        _expiryRevisions[domain] != api.readExpiryRevision(domain));
  }

  void retainedReadStarted() {
    final api = retainedApi;
    if (api is SessionManager) {
      _startedAt = api.readTime;
      _startedRevisions = {for (final d in retainedDomains) d: api.readRevision(d)};
      _startedExpiryRevisions = {for (final d in retainedDomains) d: api.readExpiryRevision(d)};
    }
  }

  void retainedReadCheck() {
    final api = retainedApi;
    if (api is SessionManager && retainedDomains.any((d) => _startedRevisions[d] != api.readRevision(d))) {
      _pending = true;
      throw const AuthFailure('data_changed');
    }
  }

  void retainedReadSucceeded() {
    _loadedAt = _startedAt;
    _revisions = _startedRevisions;
    _expiryRevisions = _startedExpiryRevisions;
  }

  void retainedFinished() {
    if (_pending && _visible) _scheduleRetained();
  }

  void _scheduleRetained() {
    if (_scheduled || !_visible || retainedApi is! SessionManager) return;
    _scheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _scheduled = false;
      if (!mounted || !_visible) return;
      if (!_stale) { _pending = false; return; }
      if (retainedBusy) { _pending = true; return; }
      _pending = false;
      unawaited(reloadRetained());
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    final visible = TickerMode.of(context);
    final becameVisible = visible && !_visible;
    _visible = visible;
    if (!_started) {
      _started = true;
      final api = retainedApi;
      if (api is SessionManager) {
        // TickerMode may be unchanged across an OS background/resume cycle.
        // Schedule after the frame so AuthGate's resume barrier remains in charge.
        _lifecycle = AppLifecycleListener(onResume: _scheduleRetained);
        _changes = api.readChanges.listen((domains) {
          if (mounted && retainedDomains.any(domains.contains)) _scheduleRetained();
        });
      }
    } else if (becameVisible) {
      _scheduleRetained();
    }
  }

  @override
  void dispose() {
    _lifecycle?.dispose();
    unawaited(_changes?.cancel());
    super.dispose();
  }
}

/// Refresh the already loaded window, without resetting it to the first page.
/// Each request is cached by its exact body (including offset). Stops if data
/// has shrunk or a server stops advancing the cursor.
Future<AuthReply> retainedPages(Future<AuthReply> Function(int) fetch, String field, int pages,
    {int start = 0}) async {
  var reply = await fetch(start);
  if (pages <= 1) return reply;
  final values = <dynamic>[...(reply.data[field] as List)];
  var offset = start;
  for (var i = 1; i < pages; i++) {
    final next = reply.data['nextOffset'];
    if (next is! int || next <= offset) break;
    offset = next;
    reply = await fetch(offset);
    values.addAll(reply.data[field] as List);
  }
  return AuthReply({...reply.data, field: values});
}
