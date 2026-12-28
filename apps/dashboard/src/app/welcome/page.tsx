import { ArrowRight } from "lucide-react";
import Link from "next/link";

import { PublicShell, StaffButton } from "@/components/public/PublicShell";
import { withBase } from "@/lib/base-path";
import { BRAND } from "@/lib/brand";

export const metadata = { title: "Welcome" };

// The front page, public. Shown at "/" to anyone without a session (the proxy
// rewrites there) and at /welcome to everyone: what we capture and how, shown
// with the real viewer, then the samples and staff sign-in. The screenshots in
// public/landing are of a real public sample in this viewer.

const SPECS: [string, string][] = [
  ["2", "egocentric cameras"],
  ["24", "hand and finger IMUs"],
  ["60", "fingertip pressure spots"],
  ["1", "shared clock for every stream"],
];

const STEPS: [string, string][] = [
  ["Capture", "Camera glasses and sensor gloves record a person doing a real task."],
  ["Encrypted upload", "Streams are encrypted on the devices and uploaded from the app."],
  ["Decrypt and sync", "The server authenticates every record, decrypts it and puts every stream on one clock."],
  ["Review", "Reviewers check each recording stream by stream and approve it, or ask for a re-record."],
  ["Training data", "Approved episodes keep video, hand motion, touch and sound in sync, ready for robot learning."],
];

const STREAMS: [string, string, string][] = [
  ["Stereo cameras", "Glasses, first person", "640 × 480 · ~25 fps"],
  ["Hand tracker", "Glasses, on-board", "per frame"],
  ["IMU", "12 per glove", "quaternion · 50 Hz"],
  ["Tactile", "30 per glove, 6 per fingertip", "counts · 50 Hz"],
  ["Audio", "Glasses microphone", "16 kHz mono"],
  ["Robot retargeting", "Starforge O1, Unitree G1", "arm and finger joints"],
];

const img = (name: string) => withBase(`/landing/${name}.webp`);

export default async function WelcomePage() {
  return (
    <PublicShell>
      {/* Hero */}
      <section className="relative isolate pt-12 pb-10 sm:pt-20">
        <div
          aria-hidden
          className="grid-bg pointer-events-none absolute inset-x-[-50vw] top-0 bottom-0 -z-10"
          style={{ maskImage: "radial-gradient(70% 70% at 30% 30%, black, transparent 75%)", WebkitMaskImage: "radial-gradient(70% 70% at 30% 30%, black, transparent 75%)" }}
        />
        <div className="inline-flex items-center gap-2 rounded-[var(--r-1)] border border-line bg-surface-2 px-2 py-1 font-mono text-[11px] tracking-wider text-muted uppercase">
          <span className="size-1.5 rounded-full bg-accent" />
          Egocentric manipulation data
        </div>
        <h1 className="mt-5 max-w-4xl text-[40px] leading-[1.08] font-semibold tracking-tight sm:text-[56px]">
          Human hands at work, captured for <span className="text-accent-text">robots to learn from.</span>
        </h1>
        <p className="mt-5 max-w-2xl text-[17px] leading-relaxed text-muted">
          Camera glasses and sensor gloves record people doing real tasks. Video, finger motion, fingertip pressure and sound land on one clock, and the motion is
          retargeted onto humanoid robots.
        </p>
        <div className="mt-8 flex flex-wrap gap-2">
          <Link href="/samples" className="inline-flex h-10 items-center gap-2 rounded-[var(--r-2)] bg-accent px-5 text-sm font-medium text-accent-ink">
            Watch a recording <ArrowRight className="size-4" />
          </Link>
          <StaffButton size="md" />
        </div>

        <dl className="mt-12 grid grid-cols-2 border-y border-line sm:grid-cols-4">
          {SPECS.map(([n, label], i) => (
            <div key={label} className={`py-5 pr-4 ${i ? "sm:border-l sm:border-line sm:pl-5" : ""} ${i % 2 ? "border-l border-line pl-5 sm:pl-5" : ""}`}>
              <dt className="sr-only">{label}</dt>
              <dd className="font-mono text-[32px] leading-none font-medium tabular-nums">{n}</dd>
              <div className="mt-2 text-[13px] text-muted">{label}</div>
            </div>
          ))}
        </dl>
      </section>

      {/* The viewer */}
      <section className="relative isolate pb-6">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-[-10%] -top-16 bottom-0 -z-10"
          style={{ background: "radial-gradient(60% 55% at 50% 40%, color-mix(in srgb, var(--accent) 14%, transparent), transparent 70%)" }}
        />
        <Frame title="Viewer · Pack a box with a glue gun" meta="public sample">
          {/* eslint-disable-next-line @next/next/no-img-element -- static screenshot under the base path */}
          <img src={img("viewer")} alt="The viewer: stereo camera feed, both hands in 3D with fingertip pressure, and a humanoid robot following the arms" className="block w-full" width={1568} height={335} />
        </Frame>
        <p className="mt-3 font-mono text-[11px] text-faint">Every stream of a recording on one screen, scrubbed together.</p>
      </section>

      {/* What's captured */}
      <section className="pt-16">
        <SectionTitle eyebrow="01 · Signals" title="One recording, every signal of the task" />
        <div className="mt-8 grid gap-4 lg:grid-cols-5">
          <Feature
            className="lg:col-span-3"
            title="Finger motion and touch"
            body="Twelve IMUs per glove give the orientation of every finger segment, the back of the hand and the wrist. Six pressure spots on each fingertip show where and how hard each finger presses."
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- static screenshot under the base path */}
            <img src={img("telemetry")} alt="IMU orientation table and the fingertip pressure matrix" className="block w-full" width={918} height={333} />
          </Feature>
          <Feature
            className="lg:col-span-2"
            title="Stereo first-person video"
            body="The glasses see what the operator sees, from both eyes, with the glasses' own hand tracker marked on every frame. Glove samples are lined up with the frames by clock checks at the start and end."
          >
            <div className="grid grid-cols-2 gap-px bg-line font-mono text-[11px]">
              {[
                ["640 × 480", "per eye"],
                ["~25 fps", "frame rate"],
                ["50 Hz", "gloves"],
                ["16 kHz", "audio"],
              ].map(([v, k]) => (
                <div key={k} className="bg-surface px-4 py-4">
                  <div className="text-[20px] text-ink tabular-nums">{v}</div>
                  <div className="mt-1 tracking-wider text-muted uppercase">{k}</div>
                </div>
              ))}
            </div>
          </Feature>
        </div>
      </section>

      {/* Robots */}
      <section className="pt-16">
        <SectionTitle eyebrow="02 · Robots" title="From human hands to humanoid arms" />
        <div className="mt-8 grid items-center gap-6 lg:grid-cols-2">
          <div className="max-w-lg">
            <p className="text-[15px] leading-relaxed text-muted">
              The glove motion drives a full humanoid: wrists placed where the person&apos;s hands were, elbows and waist solved by inverse kinematics within the
              robot&apos;s joint limits, and every finger following the glove. Arms never pass through the body or each other.
            </p>
            <ul className="mt-5 space-y-2 font-mono text-[12px] text-muted">
              <li className="flex gap-3">
                <span className="text-accent-text">—</span> {BRAND.id === "starforge" ? "Starforge O1, our humanoid" : "Starforge O1 humanoid"}
              </li>
              <li className="flex gap-3">
                <span className="text-accent-text">—</span> Unitree G1 with five-finger hands
              </li>
              <li className="flex gap-3">
                <span className="text-accent-text">—</span> Both robots driven from the same recording
              </li>
            </ul>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Frame title="Starforge O1">
              {/* eslint-disable-next-line @next/next/no-img-element -- static screenshot under the base path */}
              <img src={img("robot-o1")} alt="Starforge O1 following the operator's arms" className="block w-full" width={460} height={359} />
            </Frame>
            <Frame title="Unitree G1">
              {/* eslint-disable-next-line @next/next/no-img-element -- static screenshot under the base path */}
              <img src={img("robot-g1")} alt="Unitree G1 following the operator's arms" className="block w-full" width={460} height={359} />
            </Frame>
          </div>
        </div>
      </section>

      {/* Pipeline */}
      <section className="pt-16">
        <SectionTitle eyebrow="03 · Pipeline" title="From the device to a training-ready episode" />
        <ol className="mt-8 grid gap-px overflow-hidden rounded-[var(--r-2)] border border-line bg-line sm:grid-cols-2 lg:grid-cols-5">
          {STEPS.map(([title, body], i) => (
            <li key={title} className="bg-surface p-5">
              <div className="font-mono text-[11px] text-accent-text">{String(i + 1).padStart(2, "0")}</div>
              <div className="mt-3 text-[15px] font-medium">{title}</div>
              <p className="mt-1.5 text-[13px] leading-relaxed text-muted">{body}</p>
            </li>
          ))}
        </ol>
      </section>

      {/* Data spec */}
      <section className="pt-16">
        <SectionTitle eyebrow="04 · Spec" title="What every episode contains" />
        <div className="card mt-8 overflow-x-auto">
          <table className="w-full min-w-[560px] text-sm">
            <thead>
              <tr className="border-b border-line-strong bg-surface-2 text-left font-mono text-[11px] tracking-wide text-muted uppercase">
                <th className="py-2.5 pl-5 font-medium">Stream</th>
                <th className="py-2.5 font-medium">Source</th>
                <th className="py-2.5 pr-5 font-medium">Format</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {STREAMS.map(([stream, sensor, format]) => (
                <tr key={stream}>
                  <td className="py-3 pl-5 font-medium">{stream}</td>
                  <td className="py-3 text-muted">{sensor}</td>
                  <td className="py-3 pr-5 font-mono text-[12px] text-muted">{format}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Call to action */}
      <section className="pt-16 pb-6">
        <div className="card relative overflow-hidden px-6 py-10 sm:px-10">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-0"
            style={{ background: "radial-gradient(50% 120% at 100% 50%, color-mix(in srgb, var(--accent) 12%, transparent), transparent 70%)" }}
          />
          <div className="relative flex flex-col items-start gap-5 sm:flex-row sm:items-center">
            <div className="flex-1">
              <h2 className="text-[24px] leading-tight font-semibold tracking-tight">See a real recording, stream by stream.</h2>
              <p className="mt-1.5 text-muted">Sample episodes open in the same viewer our reviewers use. No sign-in needed.</p>
            </div>
            <Link href="/samples" className="inline-flex h-10 shrink-0 items-center gap-2 rounded-[var(--r-2)] bg-accent px-5 text-sm font-medium text-accent-ink">
              Open the samples <ArrowRight className="size-4" />
            </Link>
          </div>
        </div>
      </section>
    </PublicShell>
  );
}

function SectionTitle({ eyebrow, title }: { eyebrow: string; title: string }) {
  return (
    <div>
      <div className="font-mono text-[11px] tracking-wider text-accent-text uppercase">{eyebrow}</div>
      <h2 className="mt-2 text-[28px] leading-tight font-semibold tracking-tight sm:text-[32px]">{title}</h2>
    </div>
  );
}

/** A screenshot framed like a viewer panel. */
function Frame({ title, meta, children }: { title: string; meta?: string; children: React.ReactNode }) {
  return (
    <figure className="overflow-hidden rounded-[var(--r-2)] border border-line-strong bg-stage shadow-pop">
      <figcaption className="flex h-8 items-center gap-2 border-b border-line bg-surface-2 px-3">
        <span className="label mb-0">{title}</span>
        {meta && <span className="ml-auto font-mono text-[10px] text-faint uppercase">{meta}</span>}
      </figcaption>
      {children}
    </figure>
  );
}

function Feature({ title, body, className, children }: { title: string; body: string; className?: string; children: React.ReactNode }) {
  return (
    <div className={`card flex flex-col overflow-hidden ${className ?? ""}`}>
      <div className="border-b border-line bg-stage">{children}</div>
      <div className="p-5">
        <h3 className="text-[17px] font-medium">{title}</h3>
        <p className="mt-1.5 text-[14px] leading-relaxed text-muted">{body}</p>
      </div>
    </div>
  );
}
