import 'package:flutter/material.dart';
import 'catalog_panel.dart' show asText, itemId;
import 'home_content.dart';

/// Photo-free category shortcuts: a single icon and label, no tile card.
class FeaturedCategoryGrid extends StatelessWidget {
  const FeaturedCategoryGrid({super.key, required this.categories, this.onSelected});
  final List<HomeMap> categories;
  final ValueChanged<String>? onSelected;

  static IconData iconFor(String name) => switch (name.trim().toLowerCase()) {
    'siro' => Icons.local_drink,
    'sinh tố / mứt' => Icons.blender,
    'đường' => Icons.grain,
    'topping' => Icons.bubble_chart,
    'sữa / bột' => Icons.water_drop,
    'trà' => Icons.emoji_food_beverage,
    'đồ lẻ' => Icons.kitchen,
    'ly / bao bì' => Icons.takeout_dining,
    'mỳ cay' => Icons.ramen_dining,
    'đông lạnh' => Icons.ac_unit,
    'bánh tráng' => Icons.layers,
    _ => Icons.category_outlined,
  };

  static (Color, Color) palette(String name) => switch (name.trim().toLowerCase()) {
    'siro' => (const Color(0xFFFCE7F3), const Color(0xFF9D174D)),
    'sinh tố / mứt' => (const Color(0xFFFFEDD5), const Color(0xFF9A3412)),
    'đường' => (const Color(0xFFFEF3C7), const Color(0xFF854D0E)),
    'topping' => (const Color(0xFFEDE9FE), const Color(0xFF6D28D9)),
    'sữa / bột' => (const Color(0xFFE0F2FE), const Color(0xFF075985)),
    'trà' => (const Color(0xFFDCFCE7), const Color(0xFF166534)),
    'đồ lẻ' => (const Color(0xFFE2E8F0), const Color(0xFF334155)),
    'ly / bao bì' => (const Color(0xFFCCFBF1), const Color(0xFF115E59)),
    'mỳ cay' => (const Color(0xFFFEE2E2), const Color(0xFFB91C1C)),
    'đông lạnh' => (const Color(0xFFDBEAFE), const Color(0xFF1D4ED8)),
    'bánh tráng' => (const Color(0xFFFFEDD5), const Color(0xFF9A3412)),
    _ => (const Color(0xFFF1F5F9), const Color(0xFF475569)),
  };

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
        final (background, foreground) = palette(name);
        return Material(
          key: ValueKey('featured-category-$id'),
          color: Colors.transparent,
          child: InkWell(
            borderRadius: BorderRadius.circular(12),
            onTap: onSelected == null ? null : () => onSelected!(id),
            child: Padding(padding: const EdgeInsets.symmetric(horizontal: 2, vertical: 4),
              child: Column(children: [
                Container(width: iconSize, height: iconSize,
                  decoration: BoxDecoration(color: background, borderRadius: BorderRadius.circular(14)),
                  child: Icon(iconFor(name), size: 26, color: foreground)),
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
