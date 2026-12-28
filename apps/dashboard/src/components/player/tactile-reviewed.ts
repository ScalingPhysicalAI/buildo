// Contacts read off the video of recordings a person reviewed, for the
// tactile estimate (tactile-estimate.ts): when each hand was touching or
// holding something, how it held it and how firmly. Times are seconds on the
// video timeline; strength is the share of the sensor's range a full-force
// finger reaches in that grip (the finger's own bend then varies it).
//
// Remove with tactile-estimate.ts once the gloves' FSRs report on every finger.

/**
 * power: a tool handle in the fist. trigger: a tool handle with the index on
 * its trigger. wrap: fingers round a round thing (a jar, a part). hold:
 * fingertips and thumb on the faces of a box. pinch: thumb and index (and
 * middle) tips on a small thing. support: fingers flat under or round a
 * bowl. press: fingers flat on a surface. touch: brief fingertip contacts
 * while arranging things.
 */
export type Grip = "power" | "trigger" | "wrap" | "hold" | "pinch" | "support" | "press" | "touch";

type Contact = [startSec: number, endSec: number, grip: Grip, strength: number];

export const REVIEWED_CONTACT: Record<string, { left: Contact[]; right: Contact[] }> = {
  // Screw and unscrew with a screwdriver (16 Dec 2026, 18:56). The left hand
  // holds the round part, the right hand drives the screwdriver.
  cmxq5yquw0001gw07bs6zwlal: {
    left: [
      [12.0, 24.5, "wrap", 0.4], // picks up the part, carries it, sets it on the table
      [24.5, 57.9, "wrap", 0.55], // holds the part against the screwdriver's turning
      [61.0, 67.0, "pinch", 0.4], // steadies the screwdriver's shaft (bit change)
      [68.2, 98.0, "wrap", 0.55], // holds the part, second round of screwing
      [98.0, 100.0, "press", 0.3], // part resting on the table under the hand
      [100.9, 101.9, "hold", 0.35], // on the screwdriver with the right hand
      [108.3, 112.3, "wrap", 0.45], // both hands pick the part up
      [127.8, 128.8, "touch", 0.25], // sets things down
      [129.9, 130.7, "touch", 0.2],
    ],
    right: [
      [12.0, 13.0, "touch", 0.3], // reaches for the screwdriver
      [13.0, 24.5, "power", 0.4], // carries the screwdriver
      [24.5, 57.9, "power", 0.6], // turns the screwdriver
      [57.9, 68.2, "power", 0.45], // holds it upright for the bit change
      [68.2, 100.0, "power", 0.6], // turns the screwdriver again
      [100.0, 108.0, "power", 0.4], // holds it up
      [108.3, 112.3, "wrap", 0.4], // both hands on the part
      [112.3, 127.6, "pinch", 0.4], // holds the part up to the camera
      [127.8, 128.8, "touch", 0.25],
    ],
  },
  // Pack a box with a glue gun (16 Dec 2026, 21:43). The left hand holds the
  // box, the right hand the glue gun with the index on the trigger.
  cmxqbycq40003l708du5jx5zt: {
    left: [
      [4.0, 7.0, "hold", 0.35], // picks up the small box
      [8.2, 44.6, "hold", 0.4], // holds the small box while glue goes on
      [44.6, 54.0, "hold", 0.35], // box on the table, steadying it
      [54.0, 90.0, "hold", 0.45], // holds the small box up
      [90.0, 112.5, "hold", 0.45], // holds the larger box
      [112.5, 131.8, "hold", 0.4], // holds the box up while the glue sets
      [132.2, 136.8, "touch", 0.3], // sets the boxes down
    ],
    right: [
      [4.0, 7.0, "hold", 0.3], // on the box with the left hand
      [8.4, 9.4, "touch", 0.25], // reaches for the glue gun
      [9.4, 44.6, "trigger", 0.5], // runs glue along the box
      [44.6, 54.0, "power", 0.35], // holds the gun upright
      [54.0, 108.6, "trigger", 0.5],
      [108.6, 113.0, "power", 0.35],
      [113.0, 131.8, "trigger", 0.5],
      [132.2, 136.8, "touch", 0.3],
    ],
  },
  // Sort out and clean a room (16 Dec 2026, 17:52).
  cmxq3phn20001l508qao7we71: {
    left: [
      [6.0, 7.6, "touch", 0.25], // reaches onto the cabinet
      [8.0, 10.0, "pinch", 0.35], // picks an item off the cabinet
      [10.0, 17.0, "touch", 0.3], // arranges the cabinet top
      [17.0, 20.0, "pinch", 0.35], // moves an item
      [20.0, 27.2, "touch", 0.3],
      [30.3, 35.8, "support", 0.4], // carries the bowl with both hands
      [36.8, 46.0, "hold", 0.35], // sorts the pen holder
      [46.0, 48.2, "touch", 0.25],
      [53.4, 59.6, "wrap", 0.4], // carries the jar with both hands
      [72.2, 73.2, "touch", 0.25],
      [79.3, 80.3, "support", 0.4], // picks up the bowl
      [85.5, 88.5, "touch", 0.25], // on the oven top
      [89.0, 90.0, "hold", 0.3], // helps with the blue bottle
      [93.2, 97.0, "pinch", 0.35], // opens the bottle's cap
      [110.4, 113.4, "wrap", 0.4], // holds the spray bottle
    ],
    right: [
      [10.0, 17.0, "touch", 0.3], // arranges the cabinet top
      [20.0, 27.2, "touch", 0.3],
      [30.3, 35.8, "support", 0.4], // carries the bowl
      [35.8, 37.0, "support", 0.35], // puts it on the desk
      [39.9, 41.0, "pinch", 0.3], // a pen
      [43.0, 45.0, "touch", 0.25],
      [49.3, 50.3, "pinch", 0.3],
      [52.5, 59.6, "wrap", 0.4], // picks up and carries the jar
      [60.0, 67.8, "touch", 0.3], // arranges the cabinet top
      [72.2, 74.0, "pinch", 0.3], // desk items
      [74.2, 79.2, "touch", 0.3], // sorts the pen holder
      [79.3, 80.8, "support", 0.4], // picks up the bowl
      [88.6, 99.9, "wrap", 0.4], // holds the blue bottle
      [104.2, 106.2, "touch", 0.3], // on the desk
      [106.2, 107.2, "hold", 0.3],
      [109.3, 110.3, "hold", 0.3],
      [111.4, 113.4, "press", 0.3], // hand flat on the book
      [126.0, 128.8, "pinch", 0.3], // picks up the phone
    ],
  },
};
