// Extends app.json. Android push notifications need Firebase: when
// google-services.json (downloaded from the Firebase console for package
// com.starforgerobotics.buildotrainer) is present in this folder, it's used;
// without it the app builds and runs normally, just without push on Android.
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { ConfigContext, ExpoConfig } from "expo/config";

export default ({ config }: ConfigContext): ExpoConfig => {
  const googleServices = join(__dirname, "google-services.json");
  return {
    ...(config as ExpoConfig),
    android: {
      ...config.android,
      ...(existsSync(googleServices) ? { googleServicesFile: "./google-services.json" } : {}),
    },
  };
};
