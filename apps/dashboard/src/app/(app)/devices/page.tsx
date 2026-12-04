import { DeviceManager } from "@/components/admin/DeviceManager";
import { PageHeader } from "@/components/ui/PageHeader";
import { requireStaffPage } from "@/server/auth";
import { prisma } from "@/server/db";

export const metadata = { title: "Device keys" };

export default async function DevicesPage() {
  await requireStaffPage({ superOnly: true });
  const [pairs, collectors] = await Promise.all([
    prisma.devicePair.findMany({
      orderBy: { pairNumber: "asc" },
      select: { id: true, pairNumber: true, label: true, active: true, glassesFingerprint: true, glovesFingerprint: true, issuedToUserId: true },
    }),
    prisma.user.findMany({ select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return (
    <>
      <PageHeader title="Device keys" subtitle="Board keys for each glasses + gloves kit. Only the server uses them, to decrypt for authorised staff." />
      <DeviceManager pairs={pairs} collectors={collectors} />
    </>
  );
}
