import { z } from "zod";

export const annotationSchema = z.object({
  startMs: z.number().int().min(0).max(24 * 3600 * 1000),
  endMs: z.number().int().min(0).max(24 * 3600 * 1000),
  text: z.string().trim().min(1).max(4000),
  label: z.string().trim().max(60).nullable().optional(),
  source: z.enum(["MANUAL", "BROWSER_SPEECH", "PROVIDER"]).default("MANUAL"),
  providerName: z.string().max(60).nullable().optional(),
});
