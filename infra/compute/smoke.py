import argparse
import json
import os
import re
import time
import urllib.error
import urllib.request

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None

def verify(origin, *, catalog=False, ordering=False, intake=False, crm=False, polish=False, direct_sales=False, sales_polish=False, home=False, search_index=False, packs=False, revision=None):
    if packs and (not revision or not re.fullmatch(r"[a-f0-9]{40}", revision)):
        raise RuntimeError("pack smoke requires exact reviewed API revision")
    if not re.fullmatch(r"https://[a-z0-9-]+(?:\.[a-z0-9-]+)*\.prisma\.build", origin):
        raise RuntimeError("missing verified Prisma HTTPS service URL")
    opener = urllib.request.build_opener(NoRedirect)
    checks = [
        ("/healthz", 200, {"status": "ok", "service": "tando-api"}),
        ("/readyz", 200, {"status": "ready"}),
        ("/api/v1/me", 401, {"error": "unauthorized"}),
        ("/api/v1/admin/session", 401, {"error": "unauthorized"}),
    ]
    if catalog:
        # These routes authenticate before touching the new tables, so the
        # probe works on both baseline and extended schemas. A baseline-only
        # API returns 404, rather than the exact unauthorized response.
        checks.extend([
            ("/api/v1/catalog/groups", 401, {"error": "unauthorized"}),
            ("/api/v1/admin/catalog/groups", 401, {"error": "unauthorized"}),
            ("/api/v1/me/invoice", 401, {"error": "unauthorized"}),
            ("/api/v1/me/address-locations", 401, {"error": "unauthorized"}),
        ])
    if search_index:
        # Deployment requires the new mobile search routes. Database recovery
        # uses the independent catalog/ordering gates, including after rollback.
        checks.extend([
            ("/api/v1/catalog/search-index", 401, {"error": "unauthorized"}),
            ("/api/v1/admin/catalog/search-index", 401, {"error": "unauthorized"}),
        ])
    if ordering:
        checks.extend([
            ("/api/v1/me/cart", 401, {"error": "unauthorized"}),
            ("/api/v1/me/orders", 401, {"error": "unauthorized"}),
        ])
    if intake:
        checks.extend([
            ("/api/v1/admin/orders", 401, {"error": "unauthorized"}),
            ("/api/v1/me/notifications", 401, {"error": "unauthorized"}),
        ])
    if crm:
        checks.extend([
            ("/api/v1/admin/customers/search", 401, {"error": "unauthorized"}),
            ("/api/v1/admin/reports/sales", 401, {"error": "unauthorized"}),
        ])
    if polish:
        checks.extend([
            ("/api/v1/admin/catalog/prices/import", 401, {"error": "unauthorized"}),
            ("/api/v1/me/orders/purchased-products", 401, {"error": "unauthorized"}),
            ("/api/v1/admin/settings/contact", 401, {"error": "unauthorized"}),
            ("/api/v1/me/contact", 401, {"error": "unauthorized"}),
        ])
    if direct_sales:
        checks.extend([
            ("/api/v1/admin/customers/create", 401, {"error": "unauthorized"}),
            ("/api/v1/admin/customers/probe/edit", 401, {"error": "unauthorized"}),
            ("/api/v1/admin/customers/probe/activation", 401, {"error": "unauthorized"}),
            ("/api/v1/admin/orders/create", 401, {"error": "unauthorized"}),
        ])
    if sales_polish:
        checks.append(("/api/v1/admin/orders/probe/export", 401, {"error": "unauthorized"}))
    if home:
        checks.extend([
            ("/api/v1/admin/settings/home", 401, {"error": "unauthorized"}),
            ("/api/v1/admin/settings/home/publish", 401, {"error": "unauthorized"}),
            ("/api/v1/admin/settings/home/unpublish", 401, {"error": "unauthorized"}),
            ("/api/v1/me/home", 401, {"error": "unauthorized"}),
            ("/api/v1/me/home/popup/dismiss", 401, {"error": "unauthorized"}),
        ])
    if packs:
        checks.extend([
            ("/api/v1/catalog/products/probe/packs", 401, {"error": "unauthorized"}),
            ("/api/v1/admin/catalog/products/probe/packs", 401, {"error": "unauthorized"}),
        ])
    for path, status, expected in checks:
        ok = False
        for _ in range(6):
            try:
                try:
                    response = opener.open(origin + path, timeout=10)
                except urllib.error.HTTPError as e:
                    response = e
                with response:
                    ok = response.code == status and json.loads(response.read(4096)) == expected
                    if packs and path == "/healthz":
                        ok = ok and response.headers.get("X-Tando-Revision") == revision
            except (OSError, ValueError):
                ok = False
            if ok:
                break
            time.sleep(5)
        if not ok:
            raise RuntimeError("production smoke failed: " + path)
        print(path, "PASS", status)

if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--catalog", action="store_true")
    parser.add_argument("--ordering", action="store_true")
    parser.add_argument("--intake", action="store_true")
    parser.add_argument("--crm", action="store_true")
    parser.add_argument("--polish", action="store_true")
    parser.add_argument("--direct-sales", action="store_true")
    parser.add_argument("--sales-polish", action="store_true")
    parser.add_argument("--home", action="store_true")
    parser.add_argument("--search-index", action="store_true")
    parser.add_argument("--packs", action="store_true")
    parser.add_argument("--revision")
    args = parser.parse_args()
    verify(os.environ.get("TANDO_DEPLOY_URL", "").rstrip("/"), catalog=args.catalog, ordering=args.ordering, intake=args.intake, crm=args.crm, polish=args.polish, direct_sales=args.direct_sales, sales_polish=args.sales_polish, home=args.home, search_index=args.search_index, packs=args.packs, revision=args.revision)
