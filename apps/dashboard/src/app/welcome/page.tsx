import { Activity, ArrowRight, AudioLines, Camera, ClipboardList, Hand, ShieldCheck, SearchCheck, Video, Fingerprint } from "lucide-react";
import Link from "next/link";

import { PublicShell, StaffButton } from "@/components/public/PublicShell";
import { BRAND } from "@/lib/brand";
import { gateFor, readSession } from "@/server/auth";

export const metadata = { title: "Welcome" };

// The front page, public. Shown at "/" to anyone without a session (the proxy
// rewrites there) and at /welcome to everyone. Explains what this dashboard
// is for, lets staff sign in, and leads everyone else to the public samples.

const PURPOSE = [
  {
    icon: Video,
    title: "Collect",
    body: `Data collectors record people doing real, everyday skills with ${BRAND.appName}: camera glasses see what the hands see, and sensor gloves capture how the hands move and press.`,
  },
  {
    icon: SearchCheck,
    title: "Review",
    body: "Admins and super admins open every recording here and check it stream by stream, so only clean, complete data goes on to train robot models.",
  },
  {
    icon: ShieldCheck,
    title: "Protect",
    body: "Recordings are encrypted on the device and only decrypted on our backend. Apart from the few Preview samples staff choose to show here, the data is visible to signed-in staff only, and every view is logged.",
  },
];

const STREAMS = [
  { icon: Camera, title: "Stereo cameras", body: "Left and right first-person video from the glasses, with the on-board hand tracker." },
  { icon: Hand, title: "Hand tracking", body: "Both hands rebuilt in 3D from the gloves' motion sensors." },
  { icon: Activity, title: "IMU", body: "Orientation of the hand and fingers over time." },
  { icon: Fingerprint, title: "Tactile pressure", body: "Force at each fingertip, for both gloves." },
  { icon: AudioLines, title: "Microphone", body: "What the glasses heard, in sync with the video." },
  { icon: ClipboardList, title: "Workflow", body: "The skill being done and the instructions the collector was given." },
];

export default async function WelcomePage() {
  const signedIn = gateFor(await readSession()) === "ok";
  return (
    <PublicShell signedIn={signedIn}>
      <section className="pt-10 pb-14 sm:pt-16">
        <div className="font-mono text-[11px] tracking-[0.2em] text-accent-text uppercase">Robot training data</div>
        <h1 className="mt-3 max-w-3xl font-display text-5xl leading-[0.95] tracking-wide uppercase sm:text-6xl">Real hands, real skills, recorded for robots</h1>
        <p className="mt-5 max-w-2xl text-base text-muted sm:text-lg">
          The {BRAND.name} is where our team reviews the recordings that teach robots to use their hands. Each recording pairs first-person video with
          hand motion, fingertip pressure and sound, captured while a person does a real task.
        </p>
        <div className="mt-8 flex flex-wrap gap-3">
          <Link
            href="/samples"
            className="inline-flex h-11 items-center gap-2 rounded-[10px] bg-accent px-5 text-sm font-semibold text-accent-ink shadow-sm transition hover:brightness-105"
          >
            See the data we collect <ArrowRight className="size-4" />
          </Link>
          <StaffButton signedIn={signedIn} size="md" />
        </div>
        <p className="mt-3 text-xs text-muted">No account needed to watch the samples. Signing in is for admins and super admins only.</p>
      </section>

      <section>
        <h2 className="font-display text-2xl tracking-wide uppercase">What this dashboard is for</h2>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          {PURPOSE.map(({ icon: Icon, title, body }) => (
            <div key={title} className="card p-5">
              <Icon className="size-5 text-accent-text" />
              <div className="mt-3 font-semibold">{title}</div>
              <p className="mt-1 text-sm text-muted">{body}</p>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-12">
        <h2 className="font-display text-2xl tracking-wide uppercase">What&apos;s in a recording</h2>
        <p className="mt-1 max-w-2xl text-sm text-muted">Every stream plays on one timeline in the viewer, so you can see what the hands did at any moment.</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {STREAMS.map(({ icon: Icon, title, body }) => (
            <div key={title} className="flex gap-3 rounded-xl border border-line bg-surface/60 p-4">
              <Icon className="mt-0.5 size-4 shrink-0 text-accent-text" />
              <div>
                <div className="text-sm font-semibold">{title}</div>
                <p className="mt-0.5 text-sm text-muted">{body}</p>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="mt-12 card flex flex-col items-start gap-4 p-6 sm:flex-row sm:items-center">
        <div className="flex-1">
          <div className="font-semibold">Watch it for yourself</div>
          <p className="mt-1 text-sm text-muted">
            A few sample recordings, made in the app&apos;s Preview mode and picked by our team, open full screen in the same viewer our reviewers use.
          </p>
        </div>
        <Link href="/samples" className="inline-flex h-10 items-center gap-2 rounded-[10px] bg-accent px-4 text-sm font-semibold text-accent-ink transition hover:brightness-105">
          Browse samples <ArrowRight className="size-4" />
        </Link>
      </section>
    </PublicShell>
  );
}
