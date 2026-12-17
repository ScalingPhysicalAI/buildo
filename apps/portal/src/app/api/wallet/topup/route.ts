import { NextResponse } from "next/server";

// Top-ups are switched off: there is no payment processor, so a top-up would
// create money from nothing. The route stays so old app builds get a clear
// answer instead of a 404.
export async function POST() {
  return NextResponse.json({ error: "Wallet top-ups aren't available." }, { status: 410 });
}
