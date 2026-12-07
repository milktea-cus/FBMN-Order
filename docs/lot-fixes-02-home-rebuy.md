# LOT 02 — Remove automatic rebuy from Customer home

Remove only the homepage rebuy section, its purchase-history request, and its unused navigation callback. Keep delivering orders, all published marketing, cart behavior, Orders > SP đã mua and existing order reorder unchanged. The backend purchase-history API and historical order data are unchanged. Widget regression checks delivery navigation and that initial load and manual refresh never fetch purchased products.

Part of the owner's four-LOT release batch. PR CI and review only; do not publish APK or PWA until all four LOTs are integrated and verified.
