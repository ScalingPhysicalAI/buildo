import Link from "next/link";

import { PublicShell, StaffButton } from "@/components/public/PublicShell";
import { BRAND } from "@/lib/brand";

export const metadata = { title: "Welcome" };

// The front page, public. Shown at "/" to anyone without a session (the proxy
// rewrites there) and at /welcome to everyone: what a recording contains, the
// public samples, and staff sign-in.

const STREAMS: [string, string, string][] = [
  ["Stereo cameras", "Glasses, first person", "640 × 480 · ~25 fps"],
  ["Hand tracker", "Glasses, on-board", "per frame"],
  ["IMU", "12 per glove", "quaternion · 50 Hz"],
  ["Tactile", "30 per glove, 6 per fingertip", "counts · 50 Hz"],
  ["Audio", "Glasses microphone", "16 kHz mono"],
];

export default async function WelcomePage() {
  return (
    <PublicShell>
      <section className="pt-10 pb-10 sm:pt-16">
        <h1 className="text-[32px] leading-10 font-semibold">{BRAND.name}</h1>
        <p className="mt-2 max-w-2xl text-muted">Synchronized first-person video, hand motion, fingertip pressure and audio, recorded while people do real tasks.</p>
        <div className="mt-6 flex flex-wrap gap-2">
          <Link href="/samples" className="inline-flex h-9 items-center rounded-[var(--r-2)] bg-accent px-4 text-sm font-medium text-accent-ink">
            Samples
          </Link>
          <StaffButton size="md" />
        </div>
      </section>

      <section className="card overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <thead>
            <tr className="border-b border-line-strong bg-surface-2 text-left font-mono text-[11px] tracking-wide text-muted uppercase">
              <th className="py-2 pl-4 font-medium">Stream</th>
              <th className="py-2 font-medium">Sensor</th>
              <th className="py-2 pr-4 font-medium">Format</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-line">
            {STREAMS.map(([stream, sensor, format]) => (
              <tr key={stream}>
                <td className="py-2 pl-4 font-medium">{stream}</td>
                <td className="py-2 text-muted">{sensor}</td>
                <td className="py-2 pr-4 font-mono text-[12px] text-muted">{format}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </PublicShell>
  );
}
