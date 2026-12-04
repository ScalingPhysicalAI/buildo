import { initials } from "@/lib/format";

export function Avatar({ name, size = 32 }: { name: string; size?: number }) {
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const hue = 30 + (h % 40); // stay in the warm sand/gold band
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-[#1a1712]"
      style={{ width: size, height: size, fontSize: size * 0.38, background: `hsl(${hue} 55% 72%)` }}
      aria-hidden
    >
      {initials(name)}
    </span>
  );
}
