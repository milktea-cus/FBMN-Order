-- LOT SKU-01: additive linkage; sellable carton retains ordinary product identity.
CREATE TABLE "product_packs" (
    "cartonProductId" TEXT NOT NULL PRIMARY KEY,
    "baseProductId" TEXT NOT NULL,
    "baseVariantId" TEXT,
    "unitsPerCarton" INTEGER NOT NULL CHECK (typeof("unitsPerCarton") = 'integer' AND "unitsPerCarton" BETWEEN 1 AND 1000000),
    CHECK ("cartonProductId" <> "baseProductId"),
    CONSTRAINT "product_packs_cartonProductId_fkey" FOREIGN KEY ("cartonProductId") REFERENCES "products" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "product_packs_baseProductId_fkey" FOREIGN KEY ("baseProductId") REFERENCES "products" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "product_packs_baseVariantId_fkey" FOREIGN KEY ("baseVariantId") REFERENCES "product_variants" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "product_packs_baseProductId_baseVariantId_idx" ON "product_packs"("baseProductId", "baseVariantId");
