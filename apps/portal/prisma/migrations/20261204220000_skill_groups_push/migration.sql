-- AlterTable
ALTER TABLE "SkillDefinition" ADD COLUMN     "groupId" TEXT,
ADD COLUMN     "sortOrder" INTEGER NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "SkillGroup" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SkillGroup_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PushToken" (
    "id" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "platform" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PushToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "SkillGroup_key_key" ON "SkillGroup"("key");

-- CreateIndex
CREATE UNIQUE INDEX "PushToken_token_key" ON "PushToken"("token");

-- CreateIndex
CREATE INDEX "PushToken_userId_idx" ON "PushToken"("userId");

-- CreateIndex
CREATE INDEX "SkillDefinition_groupId_idx" ON "SkillDefinition"("groupId");

-- AddForeignKey
ALTER TABLE "SkillDefinition" ADD CONSTRAINT "SkillDefinition_groupId_fkey" FOREIGN KEY ("groupId") REFERENCES "SkillGroup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PushToken" ADD CONSTRAINT "PushToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Data: the groups the app hardcoded until now (apps/mobile/src/lib/use-cases.ts),
-- with the same skills in the same order, so the app looks identical after this.
INSERT INTO "SkillGroup" ("id", "key", "title", "description", "sortOrder", "updatedAt") VALUES
  ('grp_home',      'HOME',      'Home',       'Collect data for everyday home tasks',        0, CURRENT_TIMESTAMP),
  ('grp_shop',      'SHOP',      'Shops',      'Collect data for retail shop tasks',          1, CURRENT_TIMESTAMP),
  ('grp_office',    'OFFICE',    'Offices',    'Collect data for office tasks',               2, CURRENT_TIMESTAMP),
  ('grp_warehouse', 'WAREHOUSE', 'Warehouses', 'Collect data for warehouse logistics tasks',  3, CURRENT_TIMESTAMP),
  ('grp_hospital',  'HOSPITAL',  'Hospitals',  'Collect data for hospital support tasks',     4, CURRENT_TIMESTAMP)
ON CONFLICT ("key") DO NOTHING;

UPDATE "SkillDefinition" s SET "groupId" = g."id", "sortOrder" = v.ord
FROM (VALUES
  ('wash-dish', 'HOME', 0), ('pour-coffee', 'HOME', 1), ('load-washing-machine', 'HOME', 2), ('fold-towel', 'HOME', 3), ('wipe-counter', 'HOME', 4),
  ('greet-and-handoff', 'SHOP', 0), ('sort-pantry-items', 'SHOP', 1), ('scan-and-bag-item', 'SHOP', 2), ('restock-shelf', 'SHOP', 3),
  ('water-plant', 'OFFICE', 0), ('deliver-mail-to-desk', 'OFFICE', 1), ('tidy-meeting-room', 'OFFICE', 2), ('restock-supply-cabinet', 'OFFICE', 3),
  ('scan-and-palletize-box', 'WAREHOUSE', 0), ('pick-item-for-order', 'WAREHOUSE', 1), ('label-and-seal-package', 'WAREHOUSE', 2), ('load-truck-dock', 'WAREHOUSE', 3),
  ('deliver-meal-tray', 'HOSPITAL', 0), ('restock-supply-cart', 'HOSPITAL', 1), ('sanitize-surface', 'HOSPITAL', 2), ('fetch-and-deliver-item', 'HOSPITAL', 3)
) AS v(slug, gkey, ord)
JOIN "SkillGroup" g ON g."key" = v.gkey
WHERE s."slug" = v.slug;
