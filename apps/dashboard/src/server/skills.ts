import "server-only";

import { z } from "zod";

import { prisma } from "./db";

export const groupCreateSchema = z.object({
  title: z.string().trim().min(2).max(60),
  description: z.string().trim().min(2).max(160),
});
export const groupUpdateSchema = groupCreateSchema.partial().extend({
  active: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
});

export const skillCreateSchema = z.object({
  groupId: z.string().min(1).max(64),
  name: z.string().trim().min(2).max(80),
  summary: z.string().trim().min(2).max(200),
  instructions: z.string().trim().min(10).max(2000),
  reward: z.number().int().min(0).max(1000),
  notify: z.boolean().default(false),
});
export const skillUpdateSchema = skillCreateSchema.omit({ notify: true }).partial().extend({
  active: z.boolean().optional(),
  sortOrder: z.number().int().min(0).max(999).optional(),
});

export const notifySchema = z.object({
  title: z.string().trim().min(2).max(80),
  body: z.string().trim().min(2).max(200),
});

const slugify = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48) || "skill";

/** A slug no other skill uses: wash-dish, wash-dish-2, ... */
export async function uniqueSkillSlug(name: string): Promise<string> {
  const base = slugify(name);
  const taken = new Set((await prisma.skillDefinition.findMany({ where: { slug: { startsWith: base } }, select: { slug: true } })).map((s) => s.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

/** A group key no other group uses: KITCHEN, KITCHEN_2, ... */
export async function uniqueGroupKey(title: string): Promise<string> {
  const base = slugify(title).replace(/-/g, "_").toUpperCase().slice(0, 24);
  const taken = new Set((await prisma.skillGroup.findMany({ where: { key: { startsWith: base } }, select: { key: true } })).map((g) => g.key));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}_${i}`)) return `${base}_${i}`;
}
