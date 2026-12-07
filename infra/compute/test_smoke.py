import io
import json
import unittest
from unittest.mock import patch
from urllib.error import HTTPError

import smoke

ORIGIN = "https://catalog.prisma.build"
BASE = {
    "/healthz": (200, {"status": "ok", "service": "tando-api"}),
    "/readyz": (200, {"status": "ready"}),
    "/api/v1/me": (401, {"error": "unauthorized"}),
    "/api/v1/admin/session": (401, {"error": "unauthorized"}),
}
CATALOG = {
    path: (401, {"error": "unauthorized"}) for path in (
        "/api/v1/catalog/groups", "/api/v1/admin/catalog/groups",
        "/api/v1/me/invoice", "/api/v1/me/address-locations",
    )
}

SEARCH_INDEX = {
    path: (401, {"error": "unauthorized"}) for path in (
        "/api/v1/catalog/search-index", "/api/v1/admin/catalog/search-index",
    )
}
ORDERING = {
    path: (401, {"error": "unauthorized"}) for path in (
        "/api/v1/me/cart", "/api/v1/me/orders",
    )
}

class Response(io.BytesIO):
    def __init__(self, status, body, revision=None):
        super().__init__(json.dumps(body).encode())
        self.code = status
        self.headers = {"X-Tando-Revision": revision} if revision else {}

class Fixture:
    def __init__(self, routes, revision=None):
        self.routes = routes
        self.revision = revision
        self.paths = []

    def open(self, url, timeout):
        if not url.startswith(ORIGIN + "/") or timeout != 10:
            raise AssertionError("unexpected origin or timeout")
        path = url[len(ORIGIN):]
        self.paths.append(path)
        status, body = self.routes.get(path, (404, {"error": "not_found"}))
        if status >= 300:
            raise HTTPError(url, status, "fixture", {}, Response(status, body))
        return Response(status, body, self.revision)

class SmokeTests(unittest.TestCase):
    def check(self, routes, catalog, **features):
        fixture = Fixture(routes)
        with patch.object(smoke.urllib.request, "build_opener", return_value=fixture), \
             patch.object(smoke.time, "sleep"):
            smoke.verify(ORIGIN, catalog=catalog, **features)
        return fixture.paths

    def test_original_smoke_remains_compatible(self):
        self.assertEqual(self.check(BASE, False), list(BASE))

    def test_catalog_runtime_passes_without_auth_or_schema_writes(self):
        self.assertEqual(self.check({**BASE, **CATALOG}, True), [*BASE, *CATALOG])

    def test_ordering_recovery_preflight_accepts_runtime_without_search_index(self):
        self.assertEqual(
            self.check({**BASE, **CATALOG, **ORDERING}, True, ordering=True),
            [*BASE, *CATALOG, *ORDERING],
        )

    def test_deployment_gate_requires_both_search_index_routes(self):
        routes = {**BASE, **CATALOG, **SEARCH_INDEX}
        self.assertEqual(self.check(routes, True, search_index=True),
                         [*BASE, *CATALOG, *SEARCH_INDEX])
        for path in SEARCH_INDEX:
            for response in [(404, {"error": "not_found"}),
                             (401, {"error": "other"}),
                             (200, {"error": "unauthorized"}),
                             (302, {"error": "unauthorized"})]:
                with self.subTest(path=path, response=response), self.assertRaisesRegex(RuntimeError, path):
                    self.check({**routes, path: response}, True, search_index=True)

    def test_catalog_gate_rejects_baseline_runtime(self):
        with self.assertRaisesRegex(RuntimeError, "/api/v1/catalog/groups"):
            self.check(BASE, True)

    def test_catalog_gate_rejects_redirect_or_wrong_body(self):
        for response in [(302, {"error": "unauthorized"}), (401, {"error": "other"}), (200, {"error": "unauthorized"})]:
            with self.subTest(response=response), self.assertRaisesRegex(RuntimeError, "/api/v1/admin/catalog/groups"):
                self.check({**BASE, **CATALOG, "/api/v1/admin/catalog/groups": response}, True)

    def test_intake_smoke_rejects_old_api(self):
        from unittest.mock import patch
        fixture=Fixture(BASE)
        with patch.object(smoke.urllib.request,"build_opener",return_value=fixture), patch.object(smoke.time,"sleep"):
            with self.assertRaisesRegex(RuntimeError,"/api/v1/admin/orders"):
                smoke.verify(ORIGIN,intake=True)

    def test_crm_smoke_requires_both_protected_routes(self):
        crm = {path: (401, {"error":"unauthorized"}) for path in (
            "/api/v1/admin/customers/search", "/api/v1/admin/reports/sales")}
        fixture = Fixture({**BASE, **crm})
        with patch.object(smoke.urllib.request,"build_opener",return_value=fixture), patch.object(smoke.time,"sleep"):
            smoke.verify(ORIGIN, crm=True)
        self.assertEqual(fixture.paths,[*BASE,*crm])
        for missing in crm:
            fixture = Fixture({**BASE, **{p:v for p,v in crm.items() if p != missing}})
            with patch.object(smoke.urllib.request,"build_opener",return_value=fixture), patch.object(smoke.time,"sleep"):
                with self.assertRaisesRegex(RuntimeError,missing):
                    smoke.verify(ORIGIN, crm=True)

    def test_polish_smoke_requires_all_new_protected_routes(self):
        polish = {path: (401, {"error":"unauthorized"}) for path in (
            "/api/v1/admin/catalog/prices/import", "/api/v1/me/orders/purchased-products",
            "/api/v1/admin/settings/contact", "/api/v1/me/contact")}
        fixture = Fixture({**BASE, **polish})
        with patch.object(smoke.urllib.request,"build_opener",return_value=fixture), patch.object(smoke.time,"sleep"):
            smoke.verify(ORIGIN, polish=True)
        self.assertEqual(fixture.paths,[*BASE,*polish])
        for missing in polish:
            fixture = Fixture({**BASE, **{p:v for p,v in polish.items() if p != missing}})
            with patch.object(smoke.urllib.request,"build_opener",return_value=fixture), patch.object(smoke.time,"sleep"):
                with self.assertRaisesRegex(RuntimeError,missing):
                    smoke.verify(ORIGIN, polish=True)

    def test_direct_sales_smoke_requires_new_protected_routes(self):
        routes = {path: (401, {"error":"unauthorized"}) for path in (
            "/api/v1/admin/customers/create", "/api/v1/admin/customers/probe/edit",
            "/api/v1/admin/customers/probe/activation", "/api/v1/admin/orders/create")}
        fixture = Fixture({**BASE, **routes})
        with patch.object(smoke.urllib.request,"build_opener",return_value=fixture), patch.object(smoke.time,"sleep"):
            smoke.verify(ORIGIN, direct_sales=True)
        self.assertEqual(fixture.paths,[*BASE,*routes])
        fixture = Fixture(BASE)
        with patch.object(smoke.urllib.request,"build_opener",return_value=fixture), patch.object(smoke.time,"sleep"):
            with self.assertRaisesRegex(RuntimeError,"/api/v1/admin/customers/create"):
                smoke.verify(ORIGIN, direct_sales=True)

    def test_sales_polish_smoke_requires_export_route(self):
        route="/api/v1/admin/orders/probe/export"
        fixture=Fixture({**BASE,route:(401,{"error":"unauthorized"})})
        with patch.object(smoke.urllib.request,"build_opener",return_value=fixture), patch.object(smoke.time,"sleep"):
            smoke.verify(ORIGIN,sales_polish=True)
        self.assertEqual(fixture.paths,[*BASE,route])
        fixture=Fixture(BASE)
        with patch.object(smoke.urllib.request,"build_opener",return_value=fixture), patch.object(smoke.time,"sleep"):
            with self.assertRaisesRegex(RuntimeError,route):
                smoke.verify(ORIGIN,sales_polish=True)

    def test_home_smoke_requires_all_protected_routes(self):
        routes = {path: (401, {"error":"unauthorized"}) for path in (
            "/api/v1/admin/settings/home", "/api/v1/admin/settings/home/publish",
            "/api/v1/admin/settings/home/unpublish", "/api/v1/me/home", "/api/v1/me/home/popup/dismiss")}
        fixture = Fixture({**BASE, **routes})
        with patch.object(smoke.urllib.request,"build_opener",return_value=fixture), patch.object(smoke.time,"sleep"):
            smoke.verify(ORIGIN, home=True)
        self.assertEqual(fixture.paths,[*BASE,*routes])
        for missing in routes:
            fixture = Fixture({**BASE, **{p:v for p,v in routes.items() if p != missing}})
            with patch.object(smoke.urllib.request,"build_opener",return_value=fixture), patch.object(smoke.time,"sleep"):
                with self.assertRaisesRegex(RuntimeError,missing):
                    smoke.verify(ORIGIN, home=True)

    def test_pack_smoke_requires_exact_revision_and_both_routes(self):
        sha = "a" * 40
        routes = {**BASE, **{p: (401, {"error": "unauthorized"}) for p in (
            "/api/v1/catalog/products/probe/packs",
            "/api/v1/admin/catalog/products/probe/packs",
        )}}
        with self.assertRaisesRegex(RuntimeError, "exact reviewed API revision"):
            smoke.verify(ORIGIN, packs=True)
        for actual in (None, "b" * 40, sha):
            fixture = Fixture(routes, revision=actual)
            with patch.object(smoke.urllib.request, "build_opener", return_value=fixture), patch.object(smoke.time, "sleep"):
                if actual != sha:
                    with self.assertRaisesRegex(RuntimeError, "/healthz"):
                        smoke.verify(ORIGIN, packs=True, revision=sha)
                else:
                    smoke.verify(ORIGIN, packs=True, revision=sha)
        for path in set(routes) - set(BASE):
            fixture = Fixture({p: v for p, v in routes.items() if p != path}, revision=sha)
            with patch.object(smoke.urllib.request, "build_opener", return_value=fixture), patch.object(smoke.time, "sleep"):
                with self.assertRaisesRegex(RuntimeError, path):
                    smoke.verify(ORIGIN, packs=True, revision=sha)

    def test_invalid_origin_is_rejected(self):
        with self.assertRaisesRegex(RuntimeError, "verified Prisma HTTPS"):
            smoke.verify("https://example.invalid", catalog=True)
