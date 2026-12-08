import 'dart:async';
import 'dart:math' as math;
import 'package:flutter/material.dart';
import 'catalog_images.dart';
import 'catalog_panel.dart';
import 'home_content.dart';

/// One overlay with multiple eligible campaigns. The owning screen manages
/// eligibility/dismissal; moving between slides never writes a dismissal.
class CustomerPopupCarousel extends StatefulWidget {
  CustomerPopupCarousel({super.key, required this.campaigns,
    required this.seconds, required this.running, this.onClose, this.onAction})
    : assert(campaigns.isNotEmpty);
  final List<HomeMap> campaigns;
  final int seconds;
  final bool running;
  final VoidCallback? onClose;
  final ValueChanged<HomeMap>? onAction;

  @override
  State<CustomerPopupCarousel> createState() => _CustomerPopupCarouselState();
}

class _CustomerPopupCarouselState extends State<CustomerPopupCarousel> {
  final _controller = PageController();
  Timer? _timer;
  int _index = 0;
  bool _reducedMotion = false;
  bool _touching = false;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _reducedMotion = MediaQuery.disableAnimationsOf(context);
    _restart();
  }

  @override
  void didUpdateWidget(covariant CustomerPopupCarousel oldWidget) {
    super.didUpdateWidget(oldWidget);
    final changed = oldWidget.campaigns.map((p) => p['id']).join('|') !=
      widget.campaigns.map((p) => p['id']).join('|');
    if (changed) {
      _index = 0;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && _controller.hasClients) _controller.jumpToPage(0);
      });
    }
    if (changed || oldWidget.seconds != widget.seconds ||
        oldWidget.running != widget.running) {
      _restart();
    }
  }

  void _restart() {
    _timer?.cancel();
    if (!widget.running || _touching || _reducedMotion || widget.campaigns.length < 2) return;
    _timer = Timer(Duration(seconds: widget.seconds), () {
      if (!mounted || !widget.running || !_controller.hasClients) return;
      final next = (_index + 1) % widget.campaigns.length;
      unawaited(_controller.animateToPage(next, duration: const Duration(milliseconds: 280),
        curve: Curves.easeInOut).whenComplete(() {
          if (mounted) _restart();
        }));
    });
  }

  void _touch(bool touching) {
    _touching = touching;
    _restart();
  }

  Widget _slide(HomeMap campaign) {
    final key = campaign['imageKey'];
    final title = asText(campaign['title']);
    final description = asText(campaign['description']);
    final label = asText(campaign['buttonLabel']);
    final clickable = label.isNotEmpty && widget.onAction != null;
    void follow() => widget.onAction?.call(campaign);
    Widget fallback() => Material(color: Theme.of(context).colorScheme.surface,
      borderRadius: BorderRadius.circular(16), child: SingleChildScrollView(
        padding: const EdgeInsets.all(16), child: Column(mainAxisSize: MainAxisSize.min, children: [
          Text(title, style: Theme.of(context).textTheme.titleLarge, textAlign: TextAlign.center),
          if (description.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 8),
            child: Text(description, textAlign: TextAlign.center)),
        ])));
    final artwork = CatalogImages.canDisplayAt(context,key) ? Semantics(label: [title, description]
        .where((value) => value.isNotEmpty).join('. '), button: clickable,
        child: GestureDetector(onTap: clickable ? follow : null, child: ClipRRect(
          borderRadius: BorderRadius.circular(12),
          child: Image.network('${CatalogImages.originFor(context)}/v1/images/$key',
            fit: BoxFit.contain, errorBuilder: (_, _, _) => Center(child: fallback()),
            frameBuilder: (context, child, frame, sync) => frame != null || sync
              ? child : const Center(child: Icon(Icons.image_outlined, color: Colors.white70)),
          )))) : Center(child: fallback());
    return Column(children: [
      Expanded(child: Center(child: artwork)),
      if (label.isNotEmpty) Padding(padding: const EdgeInsets.only(top: 6),
        child: FilledButton(onPressed: clickable ? follow : null, child: Text(label))),
    ]);
  }

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, constraints) {
    final width = math.min(440.0, math.max(0.0, constraints.maxWidth - 24));
    final height = math.min(width * 1.25 + 56, math.max(0.0, constraints.maxHeight - 24));
    return Center(child: SizedBox(width: width, height: height, child: Column(children: [
      if (widget.onClose != null) Align(alignment: Alignment.centerRight,
        child: IconButton.filled(
          tooltip: 'Đóng popup', onPressed: widget.onClose,
          style: IconButton.styleFrom(backgroundColor: const Color(0xCC202020),
            foregroundColor: Colors.white), icon: const Icon(Icons.close))),
      Expanded(child: Listener(onPointerDown: (_) => _touch(true),
        onPointerUp: (_) => _touch(false), onPointerCancel: (_) => _touch(false),
        child: PageView.builder(controller: _controller, itemCount: widget.campaigns.length,
          physics: widget.campaigns.length == 1 ? const NeverScrollableScrollPhysics() : null,
          onPageChanged: (value) {
            if (!mounted || value >= widget.campaigns.length) return;
            setState(() => _index = value);
            _restart();
          },
          itemBuilder: (_, i) => _slide(widget.campaigns[i]),
        ))),
      if (widget.campaigns.length > 1) Semantics(label: 'Quảng cáo ${_index + 1} trên ${widget.campaigns.length}',
        child: Padding(padding: const EdgeInsets.only(top: 8), child: Row(
          mainAxisAlignment: MainAxisAlignment.center, children: [
            for (var i = 0; i < widget.campaigns.length; i++)
              Container(margin: const EdgeInsets.symmetric(horizontal: 3), width: i == _index ? 16 : 6,
                height: 6, decoration: BoxDecoration(
                  color: i == _index ? Theme.of(context).colorScheme.primary : const Color(0xFFBDBDBD),
                  borderRadius: BorderRadius.circular(6))),
          ],
        ))),
    ])));
  });

  @override
  void dispose() {
    _timer?.cancel();
    _controller.dispose();
    super.dispose();
  }
}
