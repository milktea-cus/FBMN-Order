import 'package:flutter_test/flutter_test.dart';
import 'package:tando/core/catalog_images.dart';

void main() {
  test('image origin never defaults to inherited infrastructure', () {
    expect(CatalogImages.origin, isEmpty);
    expect(CatalogImages.parseOrigin('https://images.example.com'), 'https://images.example.com');
    for (final value in [
      '', 'http://images.example.com', 'https://127.0.0.1',
      'https://images.example.com/path', 'https://images.example.com?token=secret',
      'https://user@images.example.com', 'https://tando-catalog-images.tando-release-vn.workers.dev',
    ]) {
      expect(CatalogImages.parseOrigin(value), isNull);
    }
    expect(CatalogImages.valid('11111111-1111-4111-8111-111111111111.jpg'), isTrue);
    expect(CatalogImages.canDisplay('11111111-1111-4111-8111-111111111111.jpg'), isFalse);
  });
}
