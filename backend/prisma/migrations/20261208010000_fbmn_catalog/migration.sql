-- Additive FBMN catalog. Never guess classifications or pack counts for historical orders.
ALTER TABLE "product_groups" ADD COLUMN "code" TEXT;
ALTER TABLE "product_groups" ADD COLUMN "line" TEXT CHECK ("line" IS NULL OR "line" IN ('NOTEBOOK','STATIONERY'));
CREATE UNIQUE INDEX "product_groups_code_key" ON "product_groups"("code");
ALTER TABLE "products" ADD COLUMN "galleryJson" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "products" ADD COLUMN "retailEnabled" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "product_variants" ADD COLUMN "galleryJson" TEXT NOT NULL DEFAULT '[]';
ALTER TABLE "order_items" ADD COLUMN "productLineSnapshot" TEXT CHECK ("productLineSnapshot" IS NULL OR "productLineSnapshot" IN ('NOTEBOOK','STATIONERY'));
ALTER TABLE "order_items" ADD COLUMN "unitsPerCartonSnapshot" INTEGER CHECK ("unitsPerCartonSnapshot" IS NULL OR (typeof("unitsPerCartonSnapshot")='integer' AND "unitsPerCartonSnapshot" BETWEEN 1 AND 1000000));
CREATE TRIGGER "order_items_fbmn_snapshot_immutable" BEFORE UPDATE OF "productLineSnapshot","unitsPerCartonSnapshot" ON "order_items"
WHEN NEW."productLineSnapshot" IS NOT OLD."productLineSnapshot" OR NEW."unitsPerCartonSnapshot" IS NOT OLD."unitsPerCartonSnapshot"
BEGIN SELECT RAISE(ABORT,'catalog_snapshot_immutable'); END;
