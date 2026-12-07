-- LOT 09B: additive home configuration and per-account campaign cooldown.
CREATE TABLE "home_content" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "revision" INTEGER NOT NULL,
  "draftJson" TEXT NOT NULL,
  "publishedJson" TEXT,
  "publishedRevision" INTEGER,
  "updatedAt" DATETIME NOT NULL
);

CREATE TABLE "home_popup_dismissals" (
  "userId" TEXT NOT NULL,
  "campaignId" TEXT NOT NULL,
  "dismissedAt" DATETIME NOT NULL,
  PRIMARY KEY ("userId", "campaignId"),
  CONSTRAINT "home_popup_dismissals_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
