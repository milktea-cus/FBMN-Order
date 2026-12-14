import 'package:flutter/material.dart';
import 'catalog_panel.dart' show asText, itemId;
import 'home_content.dart';
import 'catalog_images.dart';

/// Instance-local category artwork with a themed fallback and a short label.
class FeaturedCategoryGrid extends StatelessWidget {
  const FeaturedCategoryGrid({super.key, required this.categories, this.onSelected});
  final List<HomeMap> categories;
  final ValueChanged<String>? onSelected;

  @override
  Widget build(BuildContext context) => LayoutBuilder(builder: (context, constraints) {
    const gap = 8.0, iconSize = 46.0;
    final theme = Theme.of(context);
    final style = (theme.textTheme.labelMedium ?? const TextStyle(fontSize: 12))
      .copyWith(fontWeight: FontWeight.w600, height: 1.25, color: theme.colorScheme.onSurface);
    final scaler = MediaQuery.textScalerOf(context);
    final scale = scaler.scale(style.fontSize ?? 12) / (style.fontSize ?? 12);
    final minWidth = scale > 1.3 ? 80 * scale : 70.0;
    final columns = ((constraints.maxWidth + gap) / (minWidth + gap)).floor().clamp(2, 4).toInt();
    final lines = scale > 1.3 ? 3 : 2;
    final painter = TextPainter(
      text: TextSpan(text: List.filled(lines, 'Áy').join('\n'),
        style: style.merge(MediaQuery.boldTextOf(context) ? const TextStyle(fontWeight: FontWeight.bold) : null)),
      textDirection: Directionality.of(context), textScaler: scaler,
      locale: Localizations.maybeLocaleOf(context))..layout();
    final extent = iconSize + painter.height.ceilToDouble() + 14;
    painter.dispose();
    return GridView.builder(
      padding: EdgeInsets.zero, primary: false, shrinkWrap: true,
      physics: const NeverScrollableScrollPhysics(),
      gridDelegate: SliverGridDelegateWithFixedCrossAxisCount(
        crossAxisCount: columns, mainAxisSpacing: gap, crossAxisSpacing: gap, mainAxisExtent: extent),
      itemCount: categories.length,
      itemBuilder: (context, index) {
        final category = categories[index];
        final id = itemId(category), name = asText(category['name']);
        return Material(
          key: ValueKey('featured-category-$id'),
          color: Colors.transparent,
          child: InkWell(
            borderRadius: BorderRadius.circular(12),
            onTap: onSelected == null ? null : () => onSelected!(id),
            child: Padding(padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 4),
              child: Column(children: [
                CategoryIcon(iconKey:category['iconKey'],line:category['line'],size:iconSize),
                const SizedBox(height: 5),
                Expanded(child: Align(alignment: Alignment.topCenter, child: Text(name,
                  style: style, textAlign: TextAlign.center, maxLines: lines, overflow: TextOverflow.ellipsis))),
              ])),
          ),
        );
      },
    );
  });
}
