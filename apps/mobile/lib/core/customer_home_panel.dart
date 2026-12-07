import 'dart:async';
import 'package:flutter/material.dart';
import 'auth_api.dart';
import 'catalog_images.dart';
import 'catalog_panel.dart';
import 'home_content.dart';
import 'featured_category_grid.dart';
import 'popup_carousel.dart';
import 'ordering_panel.dart';
import 'ui_feedback.dart';

class CustomerHomePanel extends StatefulWidget {
  const CustomerHomePanel({super.key, required this.api, required this.token,
    required this.sessionError, required this.openOrders, required this.openOrder,
    this.monotonicNow});
  final AuthApi api;
  final String token;
  final ValueChanged<AuthFailure> sessionError;
  final VoidCallback openOrders;
  final ValueChanged<String> openOrder;
  final Duration Function()? monotonicNow;
  @override
  State<CustomerHomePanel> createState() => _CustomerHomePanelState();
}

class _PendingDismissal {
  const _PendingDismissal(this.until, this.endAt);
  final Duration until;
  final DateTime? endAt;
}

class _CustomerHomePanelState extends State<CustomerHomePanel> with WidgetsBindingObserver {
  static const _personalDomains = {ReadDomain.orders};
  final _watch = Stopwatch()..start();
  final _dismissed = <String, Duration>{};
  final _pending = <String, _PendingDismissal>{};
  StreamSubscription<Set<ReadDomain>>? _changes;
  Timer? _timer;
  CustomerHomeSnapshot? _snapshot;
  List<HomeMap> _popups = [];
  bool get _popupOpen => _popups.isNotEmpty;
  List<HomeMap> _deliveries = [];
  Duration _stamp = Duration.zero, _nextFetch = Duration.zero, _quietUntil = Duration.zero;
  Duration? _personalAt;
  bool _inView = false, _foreground = true, _visible = false, _loading = false,
    _personalBusy = false, _personalDirty = true, _actionBusy = false, _sending = false,
    _scheduled = false;
  String? _error, _personalError;
  Duration _retry = const Duration(seconds: 15);
  Duration get _elapsed => widget.monotonicNow?.call() ?? _watch.elapsed;
  DateTime? get _serverNow => _snapshot?.serverTime.add(_elapsed - _stamp);
  OrderingClient get _ordering => OrderingClient(widget.api, widget.token);

  @override
  void initState() {
    super.initState();
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    _foreground = lifecycle == null || lifecycle == AppLifecycleState.resumed;
    WidgetsBinding.instance.addObserver(this);
    final api = widget.api;
    if (api is SessionManager) {
      _changes = api.readChanges.listen((domains) {
        if (!mounted || !domains.any(_personalDomains.contains)) return;
        _personalDirty = true;
        if (_visible) _scheduleEntry();
      });
    }
  }

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _inView = TickerMode.of(context) && (ModalRoute.of(context)?.isCurrent ?? true);
    _updateVisibility();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (!mounted) return;
    final wasForeground = _foreground;
    _foreground = state == AppLifecycleState.resumed;
    if (wasForeground == _foreground) return;
    if (_foreground) {
      // A genuine resume gets a fresh response; AuthGate's TickerMode and
      // SessionManager credential barrier still control access.
      _nextFetch = Duration.zero;
      _personalDirty = true;
    }
    setState(_updateVisibility);
  }

  void _updateVisibility() {
    final visible = _inView && _foreground;
    if (_visible == visible) return;
    _visible = visible;
    if (!visible) {
      _timer?.cancel();
      // Leaving home while an overlay is open counts as closing it. Do not
      // perform a dismissal request while the session/page is hidden.
      if (_popupOpen) _closeLocal();
    } else {
      _scheduleEntry();
    }
  }

  void _scheduleEntry() {
    if (_scheduled || !_visible) return;
    _scheduled = true;
    WidgetsBinding.instance.addPostFrameCallback((_) {
      _scheduled = false;
      if (!mounted || !_visible) return;
      _enter();
    });
    WidgetsBinding.instance.ensureVisualUpdate();
  }

  void _enter() {
    if (_elapsed >= _nextFetch || _snapshot == null) {
      unawaited(_refresh());
    } else {
      setState(_syncPopup);
      _scheduleTimer();
      unawaited(_flushDismissals());
    }
    if (_personalDirty || _personalAt == null ||
        _elapsed - _personalAt! >= const Duration(seconds: 45)) {
      unawaited(_loadPersonal());
    }
  }

  void _fail(Object error) {
    if (!mounted) return;
    if (error is AuthFailure && error.invalidSession) widget.sessionError(error);
  }

  Future<void> _refresh({bool manual = false}) async {
    if (_loading || !_visible) return;
    if (manual) {
      refreshReads(widget.api, _personalDomains);
      _personalDirty = true;
      unawaited(_loadPersonal());
    }
    setState(() => _loading = true);
    _scheduleTimer();
    if (_personalDirty || _personalAt == null ||
        _elapsed - _personalAt! >= const Duration(seconds: 45)) {
      unawaited(_loadPersonal());
    }
    try {
      await _flushDismissals();
      if (!mounted || !_visible) return;
      final reply = await _ordering.call('home');
      // serverTime belongs to the returned snapshot, not to request dispatch.
      // A slow request must not age a newly generated server timestamp.
      final receivedAt = _elapsed;
      final snapshot = CustomerHomeSnapshot.fromJson(reply.data);
      if (!mounted) return;
      setState(() {
        _snapshot = snapshot;
        _stamp = receivedAt;
        _nextFetch = receivedAt + snapshot.refreshAfter;
        final boundary = snapshot.nextChangeAt;
        if (boundary != null) {
          final due = receivedAt + boundary.difference(snapshot.serverTime);
          if (due < _nextFetch) _nextFetch = due;
        }
        _retry = const Duration(seconds: 15);
        _error = null;
        _syncPopup();
      });
    } catch (error) {
      if (!mounted) return;
      setState(() {
        _error = 'Chưa tải lại được trang chủ. Kéo xuống để thử lại.';
        _popups = [];
        _nextFetch = _elapsed + _retry;
        _retry = Duration(seconds: (_retry.inSeconds * 2).clamp(15, 120).toInt());
      });
      _fail(error);
    } finally {
      if (mounted) {
        setState(() => _loading = false);
        _scheduleTimer();
      }
    }
  }

  Future<void> _loadPersonal() async {
    if (!_visible || _personalBusy) return;
    _personalDirty = false;
    setState(() => _personalBusy = true);
    String? errorText;
    try {
      final delivery = await _ordering.call('orders/search', method: 'POST',
        body: {'offset': 0, 'status': 'DELIVERING'});
      final list = rows(delivery.data['orders']);
      for (final order in list) {
        itemId(order);
        if (order['status'] != 'DELIVERING') throw const AuthFailure('invalid_response');
      }
      if (mounted) setState(() => _deliveries = list.take(3).toList());
    } catch (error) {
      errorText = 'Chưa tải được đơn đang giao.';
      _fail(error);
    }
    if (!mounted) return;
    if (!_visible) _personalDirty = true;
    setState(() {
      _personalError = errorText;
      _personalAt = _elapsed;
      _personalBusy = false;
    });
    if (_personalDirty && _visible) _scheduleEntry();
  }

  bool _validId(Object? id) => id is String && RegExp(r'^[A-Za-z0-9_-]{1,100}$').firstMatch(id)?.group(0) == id;

  void _syncPopup() {
    final now = _serverNow;
    final elapsed = _elapsed;
    _dismissed.removeWhere((_, until) => until <= elapsed);
    if (!_visible || now == null || _error != null) {
      _popups = [];
      return;
    }
    final candidates = (_snapshot?.popups ?? <HomeMap>[]).where((candidate) =>
      CustomerHomeSnapshot.activeAt(candidate, now) && !_dismissed.containsKey(candidate['id'])).toList();
    if (candidates.isEmpty) {
      _popups = [];
      return;
    }
    if (!_popupOpen && (_actionBusy || elapsed < _quietUntil || elapsed >= _nextFetch)) return;
    _popups = candidates;
  }

  void _scheduleTimer() {
    _timer?.cancel();
    if (!mounted || !_visible) return;
    final now = _serverNow;
    // An in-flight refresh must not keep expired artwork or a popup visible.
    // While fetching, only schedule expiry checks, not another network read.
    Duration? delay = _loading ? null : _nextFetch - _elapsed;
    // Hide content at the exact exclusive end boundary even if the next
    // network request is delayed/offline. Start times require a server refresh.
    if (now != null && _snapshot != null) {
      for (final item in [..._snapshot!.banners, ..._snapshot!.promotions,
        ..._snapshot!.popups]) {
        final end = item['endAt'] as String?;
        if (end == null) continue;
        final remaining = DateTime.parse(end).difference(now);
        if (remaining > Duration.zero && (delay == null || remaining < delay)) delay = remaining;
      }
    }
    if (delay == null) return;
    if (delay < const Duration(milliseconds: 50)) delay = const Duration(milliseconds: 50);
    _timer = Timer(delay, () {
      if (!mounted || !_visible) return;
      setState(_syncPopup);
      if (!_loading && _elapsed >= _nextFetch) {
        unawaited(_refresh());
      } else {
        _scheduleTimer();
      }
    });
  }

  void _closeLocal() {
    // Closing the carousel closes the whole offered set, not just its
    // current slide. Keep each campaign's own expiry and cooldown.
    final elapsed = _elapsed;
    for (final campaign in _popups) {
      final id = campaign['id'] as String;
      final until = elapsed + Duration(seconds: campaign['cooldownSeconds'] as int);
      _dismissed[id] = until;
      final end = campaign['endAt'] as String?;
      _pending[id] = _PendingDismissal(until, end == null ? null : DateTime.parse(end));
    }
    _quietUntil = elapsed + const Duration(seconds: 60);
    _popups = [];
  }

  void _dismiss({HomeMap? selected}) {
    if (!_popupOpen) return;
    final now = _serverNow;
    final matches = selected == null ? <HomeMap>[] : _popups.where((p) =>
      p['id'] == selected['id'] && now != null && CustomerHomeSnapshot.activeAt(p, now)).toList();
    final action = matches.length == 1 ? row(matches.single['action']) : null;
    setState(_closeLocal);
    unawaited(_flushDismissals());
    if (action != null) unawaited(_follow(action));
  }

  Future<void> _flushDismissals() async {
    if (_sending || !_visible || _pending.isEmpty) return;
    _sending = true;
    try {
      for (final entry in _pending.entries.toList()) {
        if (!mounted || !_visible) break;
        final now = _serverNow;
        final pending = entry.value;
        if (pending.until <= _elapsed ||
            (pending.endAt != null && now != null && !now.isBefore(pending.endAt!))) {
          _pending.remove(entry.key);
          continue;
        }
        try {
          final reply = await _ordering.call('home/popup/dismiss', method: 'POST', body: {'campaignId': entry.key});
          if (reply.data['ok'] != true) throw const AuthFailure('invalid_response');
          if (identical(_pending[entry.key], pending)) _pending.remove(entry.key);
        } catch (error) {
          if (error is AuthFailure && error.status == 404) {
            if (identical(_pending[entry.key], pending)) _pending.remove(entry.key);
          } else {
            _fail(error);
            break; // bounded retry at the next visible refresh, not a tight loop
          }
        }
      }
    } finally {
      _sending = false;
    }
  }

  List<HomeMap> _active(List<HomeMap> items) {
    final now = _serverNow;
    if (now == null) return [];
    return items.where((item) => CustomerHomeSnapshot.activeAt(item, now)).toList();
  }

  Future<void> _follow(HomeMap action) async {
    if (!_visible || _actionBusy) return;
    final id = action['targetId'];
    if (!_validId(id)) return;
    final type = action['type'];
    if (type == 'product') {
      await _product(id as String);
    } else if (type == 'category') {
      await _category(id as String);
    } else if (type == 'promotion') {
      final items = _active(_snapshot?.promotions ?? []);
      final match = items.where((item) => item['id'] == id);
      if (match.isNotEmpty) {
        await _promotion(match.first);
      } else {
        tandoToast(context, 'Khuyến mãi không còn hiển thị.', error: true);
      }
    }
  }

  Future<void> _runAction(Future<void> Function() action) async {
    if (_actionBusy || !_visible) return;
    setState(() => _actionBusy = true);
    try {
      await action();
    } catch (error) {
      if (mounted && _visible) tandoToast(context, authMessage(error), error: true);
      _fail(error);
    } finally {
      if (mounted) {
        setState(() => _actionBusy = false);
        if (_visible) _scheduleEntry();
      }
    }
  }

  Future<void> _add(List<Map<String, Object?>> items) async {
    await _ordering.add(items);
    if (mounted) tandoToast(context, 'Đã thêm vào giỏ hàng.');
  }

  Future<void> _product(String id) => _runAction(() async {
    final reply = await widget.api.call('/api/v1/catalog/products/$id', token: widget.token);
    final detail = row(reply.data['product']);
    if (itemId(detail) != id || detail['active'] != true) throw const AuthFailure('not_found', 404);
    if (!mounted || !_visible) return;
    await showDialog<void>(context: context, barrierDismissible: false, builder: (_) =>
      ProductCartDialog(product: detail, onAdd: _add, sessionError: widget.sessionError));
  });

  Future<void> _category(String id) => _runAction(() async {
    final reply = await widget.api.call('/api/v1/catalog/groups', token: widget.token);
    final groups = rows(reply.data['groups']).where((g) => itemId(g) == id && g['active'] == true);
    if (groups.isEmpty) throw const AuthFailure('not_found', 404);
    if (!mounted || !_visible) return;
    await Navigator.of(context).push<void>(MaterialPageRoute(builder: (_) => Scaffold(
      appBar: AppBar(title: Text(asText(groups.first['name']))),
      body: CatalogPanel(admin: false, api: widget.api, token: widget.token, initialGroupId: id,
        sessionError: widget.sessionError, onAdd: _add))));
  });

  Future<void> _promotion(HomeMap item) => _runAction(() async {
    if (_active([item]).isEmpty) return;
    await showDialog<void>(context: context, builder: (ctx) => AlertDialog(
      insetPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 16),
      title: Text(asText(item['title'])),
      content: SizedBox(width: 420, child: SingleChildScrollView(child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
          CustomerHomeArtwork(imageKey: item['imageKey']),
          const SizedBox(height: 12),
          SelectableText(asText(item['description'])),
          for (final image in item['album'] as List)
            Padding(padding: const EdgeInsets.only(top: 12), child: CustomerHomeArtwork(imageKey: image)),
        ],
      ))),
      actions: [TextButton(onPressed: () => Navigator.pop(ctx), child: const Text('Đóng'))],
    ));
  });

  Widget _section(String title, List<Widget> children, {Widget? trailing}) => Card(
    child: Padding(padding: const EdgeInsets.all(12), child: Column(
      crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          Expanded(child: Text(title, style: Theme.of(context).textTheme.titleMedium)),
          ?trailing,
        ]),
        const SizedBox(height: 6),
        ...children,
      ],
    )),
  );

  Widget _promotionCards(List<HomeMap> items) =>
    LayoutBuilder(builder: (context, constraints) {
      final width = (constraints.maxWidth * .82).clamp(120.0, 248.0).toDouble();
      final scale = MediaQuery.textScalerOf(context).scale(14) / 14;
      return SizedBox(height: width * 9 / 16 + 94 * scale,
        child: ListView.separated(
          scrollDirection: Axis.horizontal, itemCount: items.length,
          separatorBuilder: (_, _) => const SizedBox(width: 8),
          itemBuilder: (context, index) {
            final item = items[index];
            return SizedBox(width: width, child: Card(
              margin: EdgeInsets.zero, clipBehavior: Clip.antiAlias,
              child: InkWell(onTap: _actionBusy ? null : () => _promotion(item),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  CustomerHomeArtwork(imageKey: item['imageKey']),
                  Padding(padding: const EdgeInsets.fromLTRB(8, 6, 8, 2), child: Text(
                    asText(item['title']), maxLines: 2, overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.titleSmall)),
                  Padding(padding: const EdgeInsets.symmetric(horizontal: 8), child: Text(
                    asText(item['description']), maxLines: 2, overflow: TextOverflow.ellipsis,
                    style: Theme.of(context).textTheme.bodySmall)),
                ])),
            ));
          },
        ));
    });

  Widget _featuredProducts(List<HomeMap> items) =>
    LayoutBuilder(builder: (context, constraints) {
      const gap = 8.0, inset = 8.0, imageRatio = 4 / 3;
      // Two complete cards on ordinary phone widths; more on wide screens.
      final width = ((constraints.maxWidth - gap) / 2).clamp(120.0, 184.0).toDouble();
      final theme = Theme.of(context);
      final nameStyle = (theme.textTheme.titleSmall ?? const TextStyle(fontSize: 14))
        .copyWith(fontWeight: FontWeight.w600, height: 1.25);
      final priceStyle = catalogPriceStyle(context).copyWith(height: 1.25);
      final unitStyle = (theme.textTheme.bodySmall ?? const TextStyle(fontSize: 12))
        .copyWith(color: theme.colorScheme.onSurfaceVariant, height: 1.25);
      final scaler = MediaQuery.textScalerOf(context);
      final bold = MediaQuery.boldTextOf(context);
      // Measure bounded strings for the shared slots, not off-screen image
      // widgets. A long name must not move its price below neighboring prices.
      double textHeight(String value, TextStyle style, int lines) {
        final painter = TextPainter(text: TextSpan(text: value,
          style: (theme.textTheme.bodyMedium ?? const TextStyle()).merge(style)
            .merge(bold ? const TextStyle(fontWeight: FontWeight.bold) : null)),
          maxLines: lines, ellipsis: '…', textDirection: Directionality.of(context),
          textScaler: scaler, locale: Localizations.maybeLocaleOf(context))
          ..layout(maxWidth: width - 2 * inset);
        final height = painter.height.ceilToDouble();
        painter.dispose();
        return height;
      }
      double nameHeight = 0, priceHeight = 0, unitHeight = 0, packHeight=0;
      for (final item in items) {
        final name = textHeight(asText(item['name']), nameStyle, 2);
        final price = textHeight(priceRange(item), priceStyle, 2);
        final unit = textHeight(asText(item['unit']), unitStyle, 1);
        if (name > nameHeight) nameHeight = name;
        if (price > priceHeight) priceHeight = price;
        if (unit > unitHeight) unitHeight = unit;
        final pack=packPriceLabel(item).isEmpty?0.0:textHeight(packPriceLabel(item),priceStyle,6);
        if(pack>packHeight)packHeight=pack;
      }
      Widget slot(String value, TextStyle style, int lines, double height) =>
        SizedBox(height: height, child: Align(alignment: AlignmentDirectional.topStart,
          child: Text(value, style: style, maxLines: lines, overflow: TextOverflow.ellipsis)));
      return SizedBox(key: const ValueKey('featured-product-strip'),
        height: width / imageRatio + 2 * inset + nameHeight + priceHeight + unitHeight + 5 + (packHeight>0?packHeight+4:0),
        child: ListView.separated(
          scrollDirection: Axis.horizontal, itemCount: items.length,
          separatorBuilder: (_, _) => const SizedBox(width: gap),
          itemBuilder: (context, index) {
            final item = items[index];
            return SizedBox(width: width, child: Card(
              key: ValueKey('featured-product-${itemId(item)}'),
              margin: EdgeInsets.zero, clipBehavior: Clip.antiAlias, elevation: 0,
              shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14),
                side: BorderSide(color: theme.colorScheme.outlineVariant)),
              child: InkWell(onTap: _actionBusy ? null : () => _product(itemId(item)),
                child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                  CustomerHomeArtwork(imageKey: item['imageKey'], aspectRatio: imageRatio),
                  Padding(padding: const EdgeInsets.all(inset),
                    child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                      slot(asText(item['name']), nameStyle, 2, nameHeight),
                      const SizedBox(height: 3),
                      slot(priceRange(item), priceStyle, 2, priceHeight),
                      const SizedBox(height: 2),
                      slot(asText(item['unit']), unitStyle, 1, unitHeight),
                      if(packHeight>0)...[const SizedBox(height:4),slot(packPriceLabel(item),priceStyle,6,packHeight)],
                    ])),
                ])),
            ));
          },
        ));
    });

  List<Widget> _marketing() {
    final snapshot = _snapshot;
    if (snapshot == null) return [];
    final widgets = <Widget>[];
    for (final kind in snapshot.blocks) {
      switch (kind) {
        case 'hero':
          final banners = _active(snapshot.banners);
          if (banners.isNotEmpty) {
            widgets.add(CustomerHeroCarousel(banners: banners, seconds: snapshot.slideSeconds,
              running: _visible && !_popupOpen && !_actionBusy,
              onAction: (a) => _follow(a)));
          }
        case 'promotions':
          final promotions = _active(snapshot.promotions);
          if (promotions.isNotEmpty) {
            widgets.add(_section('Khuyến mãi', [_promotionCards(promotions)]));
          }
        case 'featuredProducts':
          if (snapshot.products.isNotEmpty) {
            widgets.add(Padding(padding: const EdgeInsets.symmetric(vertical: 8),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Text('Sản phẩm nổi bật', style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 8),
                _featuredProducts(snapshot.products),
              ])));
          }
        case 'featuredCategories':
          if (snapshot.categories.isNotEmpty) {
            widgets.add(Padding(padding: const EdgeInsets.symmetric(vertical: 8),
              child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
                Text('Danh mục nổi bật', style: Theme.of(context).textTheme.titleMedium),
                const SizedBox(height: 8),
                FeaturedCategoryGrid(categories: snapshot.categories,
                  onSelected: _actionBusy ? null : (id) => _category(id)),
              ])));
          }
      }
    }
    return widgets;
  }

  Widget _overlay() => Positioned.fill(child: Stack(fit: StackFit.expand, children: [
    const ModalBarrier(dismissible: false, color: Color(0x66000000)),
    SafeArea(child: CustomerPopupCarousel(
      campaigns: _popups, seconds: _snapshot!.popupSlideSeconds,
      running: _visible && !_actionBusy, onClose: _dismiss,
      onAction: (campaign) => _dismiss(selected: campaign))),
  ]));

  @override
  Widget build(BuildContext context) {
    final showing = _visible && _popupOpen;
    return PopScope(canPop: !showing, onPopInvokedWithResult: (didPop, _) {
      if (!didPop && _popupOpen) _dismiss();
    }, child: Stack(fit: StackFit.expand, children: [
      ExcludeSemantics(excluding: showing, child: ExcludeFocus(excluding: showing, child: RefreshIndicator(
        onRefresh: () => _refresh(manual: true),
        child: ListView(physics: const AlwaysScrollableScrollPhysics(), padding: const EdgeInsets.all(12), children: [
          if (_loading && _snapshot == null) const LinearProgressIndicator(),
          if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 8), child: Text(_error!)),
          ..._marketing(),
          if (_deliveries.isNotEmpty) _section('Đơn đang giao', [
            for (final order in _deliveries) ListTile(contentPadding: EdgeInsets.zero,
              leading: const Icon(Icons.local_shipping_outlined), title: OrderCodeLabel(order['code']),
               subtitle: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                 OrderStatusBadge(order['status']),
                 Text('${money(order['totalVnd'])} · ${orderTime(order['createdAt'])}'),
               ]),
              trailing: const Icon(Icons.chevron_right), onTap: () => widget.openOrder(itemId(order))),
          ], trailing: TextButton(onPressed: widget.openOrders, child: const Text('Xem đơn'))),
          if (_personalError != null) Padding(padding: const EdgeInsets.all(8), child: Text(_personalError!)),
        ]),
      ))),
      if (showing) _overlay(),
    ]));
  }

  @override
  void dispose() {
    _timer?.cancel();
    unawaited(_changes?.cancel());
    WidgetsBinding.instance.removeObserver(this);
    _watch.stop();
    _pending.clear();
    _dismissed.clear();
    super.dispose();
  }
}

class CustomerHomeArtwork extends StatelessWidget {
  const CustomerHomeArtwork({super.key, required this.imageKey, this.aspectRatio = 16 / 9});
  final Object? imageKey;
  final double aspectRatio;
  @override
  Widget build(BuildContext context) {
    Widget placeholder() => ColoredBox(color: Theme.of(context).colorScheme.surfaceContainerHighest,
      child: const Center(child: Icon(Icons.image_not_supported_outlined, size: 32)));
    return AspectRatio(aspectRatio: aspectRatio, child: ClipRRect(borderRadius: BorderRadius.circular(12),
      child: CatalogImages.canDisplay(imageKey) ? Image.network('${CatalogImages.origin}/v1/images/$imageKey',
        fit: BoxFit.contain, errorBuilder: (_, _, _) => placeholder()) : placeholder()));
  }
}

class CustomerHeroCarousel extends StatefulWidget {
  const CustomerHeroCarousel({super.key, required this.banners, required this.seconds, required this.running, required this.onAction});
  final List<HomeMap> banners;
  final int seconds;
  final bool running;
  final ValueChanged<HomeMap> onAction;
  @override
  State<CustomerHeroCarousel> createState() => _CustomerHeroCarouselState();
}

class _CustomerHeroCarouselState extends State<CustomerHeroCarousel> {
  final _controller = PageController();
  Timer? _timer;
  int _index = 0;

  @override
  void initState() {
    super.initState();
    _restart();
  }

  @override
  void didUpdateWidget(covariant CustomerHeroCarousel oldWidget) {
    super.didUpdateWidget(oldWidget);
    final before = oldWidget.banners.map((b) => b['id']).join('|');
    final after = widget.banners.map((b) => b['id']).join('|');
    if (before != after) {
      _index = 0;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _controller.hasClients) _controller.jumpToPage(0);
      });
    }
    if (before != after || oldWidget.seconds != widget.seconds || oldWidget.running != widget.running) _restart();
  }

  void _restart() {
    _timer?.cancel();
    if (!widget.running || widget.banners.length < 2) return;
    _timer = Timer.periodic(Duration(seconds: widget.seconds), (_) {
      if (!mounted || !widget.running || !_controller.hasClients) return;
      final next = (_index + 1) % widget.banners.length;
      unawaited(_controller.animateToPage(next, duration: const Duration(milliseconds: 300), curve: Curves.easeInOut));
    });
  }

  @override
  void dispose() {
    _timer?.cancel();
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Padding(padding: const EdgeInsets.only(bottom: 8), child: Column(children: [
    AspectRatio(aspectRatio: 16 / 9, child: PageView.builder(controller: _controller,
      itemCount: widget.banners.length, onPageChanged: (value) {
        if (mounted && value < widget.banners.length) setState(() => _index = value);
      }, itemBuilder: (context, index) {
        final banner = widget.banners[index], action = row(widget.banners[index]['action']);
        return Semantics(label: asText(banner['title']), button: action['type'] != 'none',
          child: InkWell(onTap: action['type'] == 'none' ? null : () => widget.onAction(action),
            child: CustomerHomeArtwork(imageKey: banner['imageKey'])));
      })),
    if (asText(widget.banners[_index]['title']).isNotEmpty)
      Padding(padding: const EdgeInsets.only(top: 4), child: Text(asText(widget.banners[_index]['title']),
        maxLines: 2, overflow: TextOverflow.ellipsis, textAlign: TextAlign.center,
        style: Theme.of(context).textTheme.titleLarge?.copyWith(
          fontFamily: 'serif', fontWeight: FontWeight.w800, fontStyle: FontStyle.italic,
          color: Theme.of(context).colorScheme.primary, height: 1.2, letterSpacing: .2))),
  ]));
}
