-- LOT 07B: additive contact preferences, no existing data rewrite.
CREATE TABLE "customer_contacts" (
  "customerId" TEXT NOT NULL PRIMARY KEY,
  "zalo" TEXT NOT NULL CHECK(length("zalo") IN (10,11) AND "zalo" GLOB '0*' AND "zalo" NOT GLOB '*[^0-9]*'),
  CONSTRAINT "customer_contacts_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
